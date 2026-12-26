import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import WebSocket from 'ws';
import { findInstalledBrowserExecutable, getGroupSessionDir } from './containers.js';
import { validateExternalUrl } from './security.js';

const STANDARD_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_CONCURRENT_CONTAINERS = Math.max(
  1,
  Number(process.env.MAX_CONCURRENT_CONTAINERS || (process.env.RENDER ? 1 : 4))
);
const CONTAINER_IDLE_TIMEOUT_MS = Math.max(
  15_000,
  Number(process.env.CONTAINER_IDLE_TIMEOUT_MS || 90_000)
);
const MAX_PENDING_CDP_COMMANDS = 100;
const MAX_CLIENT_BUFFERED_BYTES = 1_024 * 1_024; // 1 MB backpressure cap
const SCREENCAST_QUALITY = Math.max(40, Math.min(90, Number(process.env.SCREENCAST_QUALITY || 72)));
const SCREENCAST_EVERY_NTH = Math.max(
  1,
  Math.min(4, Number(process.env.SCREENCAST_EVERY_NTH || (process.env.RENDER ? 2 : 1)))
);
const CHROME_JS_MAX_OLD_SPACE_MB = Number(process.env.CHROME_JS_MAX_OLD_SPACE_MB || 0);

// Map<containerKey, { key, proc, port, startingPromise, targets, activeClients, lastActivityAt, idleTimer }>
const activeContainers = new Map();
const activeClientSockets = new Set();

function sanitizeKey(raw) {
  const safe = String(raw || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return safe || 'default';
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForCdpReady(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) return await res.json();
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for isolated browser session to start.');
}

async function clearStaleProfileLocks(profileDir) {
  // After abrupt container restarts (e.g. Render redeploy), stale Chromium locks
  // can point to the old container hostname/PID and block reopening the profile.
  const lockFiles = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];
  await Promise.all(
    lockFiles.map((name) => fsp.rm(path.join(profileDir, name), { force: true }).catch(() => {}))
  );
}

function clearIdleTimer(entry) {
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
}

function scheduleIdleShutdown(entry) {
  clearIdleTimer(entry);
  if (entry.activeClients.size > 0) return;
  entry.idleTimer = setTimeout(() => {
    entry.idleTimer = null;
    if (activeContainers.get(entry.key) === entry && entry.activeClients.size === 0) {
      console.log(`[cdp] Stopping idle browser container "${entry.key}" to free memory.`);
      stopContainerProcess(entry.key).catch(() => {});
    }
  }, CONTAINER_IDLE_TIMEOUT_MS);
  entry.idleTimer.unref?.();
}

async function evictIdleContainerIfNeeded(requestedKey) {
  if (activeContainers.size < MAX_CONCURRENT_CONTAINERS) return;
  if (activeContainers.has(requestedKey)) return;

  // Prefer stopping the least-recently-used idle container first (never kill active users!)
  const idleEntries = Array.from(activeContainers.values())
    .filter((entry) => entry.activeClients.size === 0 && !entry.startingPromise)
    .sort((a, b) => a.lastActivityAt - b.lastActivityAt);

  if (idleEntries.length > 0) {
    const victim = idleEntries[0];
    console.log(
      `[cdp] Container limit (${MAX_CONCURRENT_CONTAINERS}) reached; evicting idle container "${victim.key}".`
    );
    await stopContainerProcess(victim.key);
    return;
  }

  throw new Error(
    `Server reached its maximum of ${MAX_CONCURRENT_CONTAINERS} active browser session(s) for available memory. Close an unused live tab and try again.`
  );
}

function buildBrowserArgs(port, profileDir) {
  const args = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profileDir}`,
    `--user-agent=${STANDARD_CHROME_UA}`,
    '--window-size=1280,800',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-domain-reliability',
    '--disable-extensions',
    '--disable-sync',
    '--disable-translate',
    '--metrics-recording-only',
    '--mute-audio',
    '--renderer-process-limit=2',
  ];

  if (CHROME_JS_MAX_OLD_SPACE_MB > 0) {
    args.push(`--js-flags=--max-old-space-size=${CHROME_JS_MAX_OLD_SPACE_MB}`);
  }

  if (process.platform === 'linux') {
    args.push('--no-sandbox', '--disable-setuid-sandbox', '--no-zygote');
  }

  args.push('about:blank');
  return args;
}

async function getOrStartContainer(rawKey) {
  const key = sanitizeKey(rawKey);
  const existing = activeContainers.get(key);
  if (existing) {
    existing.lastActivityAt = Date.now();
    clearIdleTimer(existing);
    if (existing.startingPromise) {
      await existing.startingPromise;
      return existing;
    }
    if (existing.proc && existing.proc.exitCode === null && !existing.proc.killed) {
      return existing;
    }
    activeContainers.delete(key);
  }

  await evictIdleContainerIfNeeded(key);

  const exe = findInstalledBrowserExecutable();
  if (!exe) {
    throw new Error('Chromium, Google Chrome, or Microsoft Edge is required for live isolated tabs.');
  }

  const profileDir = path.join(getGroupSessionDir(key), 'browser-profile');
  await fsp.mkdir(profileDir, { recursive: true });
  await clearStaleProfileLocks(profileDir);

  const entry = {
    key,
    proc: null,
    port: null,
    targets: new Map(),
    activeClients: new Set(),
    lastActivityAt: Date.now(),
    idleTimer: null,
    startingPromise: null,
  };
  activeContainers.set(key, entry);

  entry.startingPromise = (async () => {
    const port = await getFreePort();
    entry.port = port;

    const proc = spawn(exe, buildBrowserArgs(port, profileDir), {
      stdio: 'ignore',
      shell: false,
    });

    entry.proc = proc;
    let spawnError = null;
    proc.on('error', (err) => {
      spawnError = err;
      clearIdleTimer(entry);
      if (activeContainers.get(key) === entry) {
        activeContainers.delete(key);
      }
    });
    proc.on('exit', () => {
      clearIdleTimer(entry);
      if (activeContainers.get(key) === entry) {
        activeContainers.delete(key);
      }
    });

    if (spawnError) throw spawnError;
    await waitForCdpReady(port);
    if (spawnError) throw spawnError;
    entry.startingPromise = null;
  })();

  try {
    await entry.startingPromise;
    return entry;
  } catch (err) {
    clearIdleTimer(entry);
    activeContainers.delete(key);
    try {
      entry.proc?.kill('SIGTERM');
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

async function createOrReuseTarget(container, tabId, initialUrl) {
  const listRes = await fetch(`http://127.0.0.1:${container.port}/json/list`, {
    signal: AbortSignal.timeout(5000),
  });
  const list = await listRes.json();

  const known = container.targets.get(tabId);
  if (known) {
    const match = list.find((t) => t.id === known.targetId && t.type === 'page');
    if (match) {
      return { target: match, isNew: false };
    }
  }

  // Prune stale target mappings whose CDP page no longer exists
  const liveIds = new Set(list.filter((t) => t.type === 'page').map((t) => t.id));
  for (const [k, v] of container.targets.entries()) {
    if (!liveIds.has(v.targetId)) {
      container.targets.delete(k);
    }
  }

  // Reuse initial blank target once
  const ownedIds = new Set(Array.from(container.targets.values()).map((v) => v.targetId));
  const freeBlank = list.find(
    (t) => t.type === 'page' && t.url === 'about:blank' && !ownedIds.has(t.id)
  );

  let target = freeBlank;
  if (!target) {
    let newRes = await fetch(`http://127.0.0.1:${container.port}/json/new?about:blank`, {
      method: 'PUT',
      signal: AbortSignal.timeout(5000),
    });
    if (!newRes.ok) {
      newRes = await fetch(`http://127.0.0.1:${container.port}/json/new?about:blank`, {
        signal: AbortSignal.timeout(5000),
      });
    }
    target = await newRes.json();
  }

  container.targets.set(tabId, { targetId: target.id, url: initialUrl });
  return { target, isNew: true };
}

export function getCdpStats() {
  let idleContainers = 0;
  for (const entry of activeContainers.values()) {
    if (entry.activeClients.size === 0) idleContainers += 1;
  }
  return {
    activeContainers: activeContainers.size,
    idleContainers,
    activeWebSockets: activeClientSockets.size,
    maxContainers: MAX_CONCURRENT_CONTAINERS,
  };
}

export async function stopContainerProcess(rawKey) {
  const key = sanitizeKey(rawKey);
  const entry = activeContainers.get(key);
  if (!entry) return;
  clearIdleTimer(entry);
  activeContainers.delete(key);
  entry.targets.clear();

  try {
    if (entry.proc && entry.proc.exitCode === null) {
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          try {
            if (entry.proc.exitCode === null) {
              entry.proc.kill('SIGKILL');
            }
          } catch {
            // Ignore force-kill error
          }
          finish();
        }, 3000);
        entry.proc.once('exit', finish);
        try {
          entry.proc.kill('SIGTERM');
        } catch {
          finish();
        }
      });
    }
  } catch {
    // Ignore kill error
  }
}

export async function stopAllContainers() {
  const keys = Array.from(activeContainers.keys());
  await Promise.all(keys.map((k) => stopContainerProcess(k)));
}

export async function attachLiveTabWebSocket(
  clientWs,
  { tabId, containerKey, url, safeBrowsing = true, initialWidth = 1280, initialHeight = 800 }
) {
  let container = null;
  let cdpWs = null;
  let closed = false;
  let cmdId = 1;
  let currentWidth = Math.max(360, Math.min(1280, Math.round(Number(initialWidth) || 1280)));
  let currentHeight = Math.max(300, Math.min(800, Math.round(Number(initialHeight) || 800)));

  // Single-listener CDP command map prevents MaxListenersExceededWarning and listener leaks
  const pendingCdpCommands = new Map();
  activeClientSockets.add(clientWs);

  const settleAllPending = () => {
    for (const entry of pendingCdpCommands.values()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    pendingCdpCommands.clear();
  };

  const cdpSend = (method, params = {}) => {
    if (closed || !cdpWs || cdpWs.readyState !== WebSocket.OPEN) {
      return Promise.resolve(null);
    }
    if (pendingCdpCommands.size >= MAX_PENDING_CDP_COMMANDS) {
      return Promise.resolve(null);
    }
    const id = cmdId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingCdpCommands.delete(id);
        resolve(null);
      }, 6000);
      timer.unref?.();
      pendingCdpCommands.set(id, { resolve, timer });
      try {
        cdpWs.send(JSON.stringify({ id, method, params }));
      } catch {
        clearTimeout(timer);
        pendingCdpCommands.delete(id);
        resolve(null);
      }
    });
  };

  const sendClient = (payload) => {
    if (closed || clientWs.readyState !== WebSocket.OPEN) return;
    if (payload.type === 'frame' && clientWs.bufferedAmount > MAX_CLIENT_BUFFERED_BYTES) {
      return;
    }
    try {
      clientWs.send(JSON.stringify(payload));
    } catch {
      // Ignore send errors on closing sockets
    }
  };

  const handleClientMessage = async (raw) => {
    if (closed) return;
    if (container) container.lastActivityAt = Date.now();
    try {
      const cmd = JSON.parse(raw.toString());
      if (cmd.type === 'mouse') {
        await cdpSend('Input.dispatchMouseEvent', {
          type: cmd.eventType,
          x: Math.round(cmd.x || 0),
          y: Math.round(cmd.y || 0),
          button: cmd.button || 'none',
          clickCount: cmd.clickCount || 0,
          deltaX: cmd.deltaX || 0,
          deltaY: cmd.deltaY || 0,
        });
      } else if (cmd.type === 'key') {
        await cdpSend('Input.dispatchKeyEvent', {
          type: cmd.eventType,
          key: cmd.key,
          code: cmd.code,
          text: cmd.text,
          unmodifiedText: cmd.text,
          windowsVirtualKeyCode: cmd.windowsVirtualKeyCode || 0,
          modifiers: cmd.modifiers || 0,
        });
      } else if (cmd.type === 'insertText' && cmd.text) {
        await cdpSend('Input.insertText', { text: String(cmd.text) });
      } else if (cmd.type === 'resize') {
        await startScreencast(cmd.width, cmd.height);
      } else if (cmd.type === 'navigate' && cmd.url) {
        await safeNavigate(cmd.url);
      } else if (cmd.type === 'reload') {
        await cdpSend('Page.reload', { ignoreCache: false });
      } else if (cmd.type === 'back') {
        const hist = await cdpSend('Page.getNavigationHistory');
        if (hist && hist.currentIndex > 0) {
          const entry = hist.entries[hist.currentIndex - 1];
          await cdpSend('Page.navigateToHistoryEntry', { entryId: entry.id });
        }
      } else if (cmd.type === 'forward') {
        const hist = await cdpSend('Page.getNavigationHistory');
        if (hist && hist.currentIndex < hist.entries.length - 1) {
          const entry = hist.entries[hist.currentIndex + 1];
          await cdpSend('Page.navigateToHistoryEntry', { entryId: entry.id });
        }
      }
    } catch (err) {
      sendClient({ type: 'error', message: err.message });
    }
  };

  const handleCdpMessage = (raw) => {
    if (closed) return;
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (typeof msg.id === 'number') {
      const pending = pendingCdpCommands.get(msg.id);
      if (pending) {
        clearTimeout(pending.timer);
        pendingCdpCommands.delete(msg.id);
        pending.resolve(msg.result || null);
      }
      return;
    }

    if (msg.method === 'Page.screencastFrame') {
      const { data, metadata, sessionId } = msg.params || {};
      if (sessionId !== undefined) {
        cdpSend('Page.screencastFrameAck', { sessionId }).catch(() => {});
      }
      if (data) {
        sendClient({
          type: 'frame',
          data,
          width: metadata?.deviceWidth || currentWidth,
          height: metadata?.deviceHeight || currentHeight,
        });
      }
    } else if (
      msg.method === 'Page.frameNavigated' ||
      msg.method === 'Page.navigatedWithinDocument' ||
      msg.method === 'Page.loadEventFired'
    ) {
      sendMetaFromPage().catch(() => {});
    }
  };

  const handleCdpClose = () => {
    if (closed) return;
    sendClient({ type: 'error', message: 'Browser session disconnected. Click Retry to reconnect.' });
    cleanup();
    try {
      clientWs.close();
    } catch {
      // Ignore close error
    }
  };

  const handleCdpError = () => {
    if (closed) return;
    sendClient({ type: 'error', message: 'Browser connection error. Click Retry to reconnect.' });
    cleanup();
    try {
      clientWs.close();
    } catch {
      // Ignore close error
    }
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;

    activeClientSockets.delete(clientWs);
    clientWs.off('message', handleClientMessage);
    clientWs.off('close', handleClientClose);
    clientWs.off('error', handleClientClose);

    if (cdpWs) {
      if (cdpWs.readyState === WebSocket.OPEN) {
        try {
          cdpWs.send(JSON.stringify({ id: cmdId++, method: 'Page.stopScreencast', params: {} }));
        } catch {
          // Ignore stop screencast errors
        }
      }
      cdpWs.off('message', handleCdpMessage);
      cdpWs.off('close', handleCdpClose);
      cdpWs.off('error', handleCdpError);
      try {
        cdpWs.close();
      } catch {
        // Ignore close error
      }
      cdpWs = null;
    }

    settleAllPending();

    if (container) {
      container.activeClients.delete(clientWs);
      container.lastActivityAt = Date.now();
      if (container.activeClients.size === 0) {
        scheduleIdleShutdown(container);
      }
    }
  };

  const handleClientClose = () => cleanup();

  const startScreencast = async (w, h) => {
    currentWidth = Math.max(360, Math.min(1280, Math.round(w || 1280)));
    currentHeight = Math.max(300, Math.min(800, Math.round(h || 800)));
    await cdpSend('Emulation.setDeviceMetricsOverride', {
      width: currentWidth,
      height: currentHeight,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdpSend('Page.stopScreencast');
    await cdpSend('Page.startScreencast', {
      format: 'jpeg',
      quality: SCREENCAST_QUALITY,
      maxWidth: currentWidth,
      maxHeight: currentHeight,
      everyNthFrame: SCREENCAST_EVERY_NTH,
    });
  };

  const safeNavigate = async (targetUrl) => {
    const parsed = await validateExternalUrl(targetUrl, { safeBrowsing });
    await cdpSend('Page.navigate', { url: parsed.toString() });
  };

  const sendMetaFromPage = async () => {
    const info = await cdpSend('Runtime.evaluate', {
      expression: 'JSON.stringify({ url: location.href, title: document.title })',
      returnByValue: true,
    });
    try {
      const parsed = JSON.parse(info?.result?.value || '{}');
      if (parsed.url && parsed.url !== 'about:blank') {
        sendClient({ type: 'meta', url: parsed.url, title: parsed.title || parsed.url });
      }
    } catch {
      // Ignore eval parse error
    }
  };

  clientWs.once('close', handleClientClose);
  clientWs.once('error', handleClientClose);

  try {
    sendClient({ type: 'status', status: 'starting', message: 'Starting isolated browser tab...' });
    container = await getOrStartContainer(containerKey);
    if (closed) return;

    container.activeClients.add(clientWs);
    container.lastActivityAt = Date.now();
    clearIdleTimer(container);

    const { target, isNew } = await createOrReuseTarget(container, tabId, url);
    if (closed) {
      cleanup();
      return;
    }

    cdpWs = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cdpWs.off('error', onErr);
        resolve();
      };
      const onErr = (err) => {
        cdpWs.off('open', onOpen);
        reject(err);
      };
      cdpWs.once('open', onOpen);
      cdpWs.once('error', onErr);
    });

    if (closed) {
      cleanup();
      return;
    }

    // Register exactly ONE message listener on each socket
    cdpWs.on('message', handleCdpMessage);
    cdpWs.once('close', handleCdpClose);
    cdpWs.once('error', handleCdpError);
    clientWs.on('message', handleClientMessage);

    await cdpSend('Page.enable');
    await cdpSend('Runtime.enable');
    await cdpSend('Emulation.setUserAgentOverride', { userAgent: STANDARD_CHROME_UA });
    await startScreencast(currentWidth, currentHeight);

    if (isNew || !target.url || target.url === 'about:blank') {
      await safeNavigate(url);
    } else {
      await sendMetaFromPage();
    }

    sendClient({ type: 'status', status: 'ready' });
  } catch (err) {
    sendClient({ type: 'error', message: err.message || 'Could not start live tab session.' });
    cleanup();
    try {
      clientWs.close();
    } catch {
      // Ignore close error
    }
  }
}
