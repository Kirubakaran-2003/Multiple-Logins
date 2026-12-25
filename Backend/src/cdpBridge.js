import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import WebSocket from 'ws';
import { findInstalledBrowserExecutable, getGroupSessionDir } from './containers.js';
import { validateExternalUrl } from './security.js';

const STANDARD_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Map<containerKey, { proc, port, startingPromise, targets: Map<tabId, { targetId, url }> }>
const activeContainers = new Map();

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
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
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

async function getOrStartContainer(rawKey) {
  const key = sanitizeKey(rawKey);
  const existing = activeContainers.get(key);
  if (existing) {
    if (existing.startingPromise) {
      await existing.startingPromise;
      return existing;
    }
    if (existing.proc && existing.proc.exitCode === null && !existing.proc.killed) {
      return existing;
    }
  }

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
    startingPromise: null,
  };
  activeContainers.set(key, entry);

  entry.startingPromise = (async () => {
    const port = await getFreePort();
    entry.port = port;

    const browserArgs = [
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
      '--disable-extensions',
      '--mute-audio',
      'about:blank',
    ];
    if (process.platform === 'linux') {
      browserArgs.push('--no-sandbox', '--disable-setuid-sandbox');
    }

    const proc = spawn(exe, browserArgs, {
      stdio: 'ignore',
      shell: false,
    });

    entry.proc = proc;
    let spawnError = null;
    proc.on('error', (err) => {
      spawnError = err;
      if (activeContainers.get(key) === entry) {
        activeContainers.delete(key);
      }
    });
    proc.on('exit', () => {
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
    activeContainers.delete(key);
    try {
      entry.proc?.kill();
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

async function createOrReuseTarget(container, tabId, initialUrl) {
  const listRes = await fetch(`http://127.0.0.1:${container.port}/json/list`);
  const list = await listRes.json();

  const known = container.targets.get(tabId);
  if (known) {
    const match = list.find((t) => t.id === known.targetId && t.type === 'page');
    if (match) {
      return { target: match, isNew: false };
    }
  }

  // If initial blank target is unused, reuse it once
  const ownedIds = new Set(Array.from(container.targets.values()).map((v) => v.targetId));
  const freeBlank = list.find(
    (t) => t.type === 'page' && t.url === 'about:blank' && !ownedIds.has(t.id)
  );

  let target = freeBlank;
  if (!target) {
    let newRes = await fetch(`http://127.0.0.1:${container.port}/json/new?about:blank`, {
      method: 'PUT',
    });
    if (!newRes.ok) {
      newRes = await fetch(`http://127.0.0.1:${container.port}/json/new?about:blank`);
    }
    target = await newRes.json();
  }

  container.targets.set(tabId, { targetId: target.id, url: initialUrl });
  return { target, isNew: true };
}

export async function stopContainerProcess(rawKey) {
  const key = sanitizeKey(rawKey);
  const entry = activeContainers.get(key);
  if (!entry) return;
  activeContainers.delete(key);
  try {
    if (entry.proc && entry.proc.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2500);
        entry.proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        entry.proc.kill('SIGTERM');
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
  let cdpWs = null;
  let closed = false;
  let cmdId = 1;
  let currentWidth = Math.max(360, Math.min(2560, Math.round(Number(initialWidth) || 1280)));
  let currentHeight = Math.max(300, Math.min(1600, Math.round(Number(initialHeight) || 800)));

  const closeHandler = () => {
    closed = true;
    try {
      if (cdpWs && cdpWs.readyState === WebSocket.OPEN) {
        cdpSend('Page.stopScreencast').catch(() => {});
      }
      cdpWs?.close();
    } catch {
      // Ignore close error
    }
  };
  clientWs.on('close', closeHandler);

  const sendClient = (payload) => {
    if (!closed && clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify(payload));
    }
  };

  const cdpSend = (method, params = {}) => {
    if (!cdpWs || cdpWs.readyState !== WebSocket.OPEN) return Promise.resolve(null);
    const id = cmdId++;
    return new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(null), 6000);
      const onMsg = (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.id === id) {
            clearTimeout(timeout);
            cdpWs.off('message', onMsg);
            resolve(msg.result || null);
          }
        } catch {
          // Ignore malformed CDP message
        }
      };
      cdpWs.on('message', onMsg);
      cdpWs.send(JSON.stringify({ id, method, params }));
    });
  };

  const startScreencast = async (w, h) => {
    currentWidth = Math.max(360, Math.min(2560, Math.round(w || 1280)));
    currentHeight = Math.max(300, Math.min(1600, Math.round(h || 800)));
    await cdpSend('Emulation.setDeviceMetricsOverride', {
      width: currentWidth,
      height: currentHeight,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdpSend('Page.stopScreencast');
    await cdpSend('Page.startScreencast', {
      format: 'jpeg',
      quality: 86,
      maxWidth: currentWidth,
      maxHeight: currentHeight,
      everyNthFrame: 1,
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

  try {
    sendClient({ type: 'status', status: 'starting', message: 'Starting isolated browser tab...' });
    const container = await getOrStartContainer(containerKey);
    const { target, isNew } = await createOrReuseTarget(container, tabId, url);

    cdpWs = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      cdpWs.once('open', resolve);
      cdpWs.once('error', reject);
    });

    if (closed) {
      cdpWs.close();
      return;
    }

    clientWs.on('message', async (raw) => {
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
    });

    cdpWs.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'Page.screencastFrame') {
          const { data, metadata, sessionId } = msg.params;
          cdpSend('Page.screencastFrameAck', { sessionId }).catch(() => {});
          sendClient({
            type: 'frame',
            data,
            width: metadata?.deviceWidth || currentWidth,
            height: metadata?.deviceHeight || currentHeight,
          });
        } else if (
          msg.method === 'Page.frameNavigated' ||
          msg.method === 'Page.navigatedWithinDocument' ||
          msg.method === 'Page.loadEventFired'
        ) {
          sendMetaFromPage().catch(() => {});
        }
      } catch {
        // Ignore CDP parse errors
      }
    });

    cdpWs.on('close', () => {
      if (!closed) {
        sendClient({ type: 'error', message: 'Browser session disconnected. Click Retry to reconnect.' });
        try {
          clientWs.close();
        } catch {
          // Ignore close error
        }
      }
    });

    await cdpSend('Page.enable');
    await cdpSend('Runtime.enable');
    await cdpSend('Emulation.setUserAgentOverride', { userAgent: STANDARD_CHROME_UA });
    await startScreencast(currentWidth, currentHeight);

    // Navigate if target is fresh or currently blank
    if (isNew || !target.url || target.url === 'about:blank') {
      await safeNavigate(url);
    } else {
      await sendMetaFromPage();
    }

    sendClient({ type: 'status', status: 'ready' });
  } catch (err) {
    sendClient({ type: 'error', message: err.message || 'Could not start live tab session.' });
    clientWs.close();
  }
}
