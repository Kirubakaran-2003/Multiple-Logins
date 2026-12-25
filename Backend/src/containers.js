import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateExternalUrl } from './security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.env.VERCEL
    ? path.join(os.tmpdir(), 'multiple-logins-data')
    : path.resolve(__dirname, '..', 'data');
const CONTAINERS_ROOT = path.join(DATA_DIR, 'containers');

function sanitizeGroupId(groupId) {
  const safe = String(groupId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return safe || 'default';
}

export function getGroupSessionDir(groupId) {
  return path.join(CONTAINERS_ROOT, sanitizeGroupId(groupId));
}

function getCookieFilePath(groupId) {
  return path.join(getGroupSessionDir(groupId), 'cookies.json');
}

function getBrowserProfileDir(groupId) {
  return path.join(getGroupSessionDir(groupId), 'browser-profile');
}

let cachedBrowserExe;

export function findInstalledBrowserExecutable() {
  if (cachedBrowserExe !== undefined) return cachedBrowserExe;

  const envCandidates = [
    process.env.CHROME_PATH,
    process.env.CHROMIUM_EXECUTABLE_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
  ].filter(Boolean);

  const platformCandidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : [
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/snap/bin/chromium',
          ];

  for (const exe of [...envCandidates, ...platformCandidates]) {
    try {
      if (fs.existsSync(exe)) {
        cachedBrowserExe = exe;
        return exe;
      }
    } catch {
      // Ignore permission/stat errors
    }
  }

  cachedBrowserExe = null;
  return null;
}

export function getContainersRoot() {
  return CONTAINERS_ROOT;
}

export async function getContainerStatus(groupId) {
  const profileDir = getBrowserProfileDir(groupId);
  const cookieFile = getCookieFilePath(groupId);
  let hasBrowserProfile = false;
  let hasProxyCookies = false;
  let cookieCount = 0;

  try {
    await fsp.access(profileDir);
    hasBrowserProfile = true;
  } catch {
    hasBrowserProfile = false;
  }

  try {
    const raw = await fsp.readFile(cookieFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      hasProxyCookies = true;
      cookieCount = parsed.length;
    }
  } catch {
    hasProxyCookies = false;
  }

  return {
    hasBrowserProfile,
    hasProxyCookies,
    cookieCount,
    browserAvailable: Boolean(findInstalledBrowserExecutable()),
  };
}

export async function launchIsolatedContainer({ groupId, url }) {
  const parsed = await validateExternalUrl(url, { safeBrowsing: true });
  const exe = findInstalledBrowserExecutable();
  if (!exe) {
    throw new Error('No Chromium-based browser (Chrome or Edge) found on this machine.');
  }

  const profileDir = getBrowserProfileDir(groupId);
  await fsp.mkdir(profileDir, { recursive: true });

  const launchArgs = [
    `--user-data-dir=${profileDir}`,
    `--app=${parsed.toString()}`,
    '--no-first-run',
    '--no-default-browser-check',
  ];
  if (process.platform === 'linux') {
    launchArgs.push('--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage');
  }

  const child = spawn(exe, launchArgs, {
    detached: true,
    stdio: 'ignore',
    shell: false,
  });
  child.unref();

  return {
    launched: true,
    url: parsed.toString(),
    executable: path.basename(exe),
    profileDir,
  };
}

export async function clearGroupSessionData(groupId) {
  const dir = getGroupSessionDir(groupId);
  await fsp.rm(dir, { recursive: true, force: true });
  return { cleared: true };
}

// ========================
// Per-Group Proxy Cookie Jar
// ========================
async function readCookieJar(groupId) {
  try {
    const raw = await fsp.readFile(getCookieFilePath(groupId), 'utf8');
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function writeCookieJar(groupId, cookies) {
  const dir = getGroupSessionDir(groupId);
  await fsp.mkdir(dir, { recursive: true });
  const target = getCookieFilePath(groupId);
  const tmp = `${target}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(cookies, null, 2), 'utf8');
  await fsp.rename(tmp, target);
}

function parseSetCookieLine(line, requestUrl) {
  const parts = String(line).split(';').map((p) => p.trim());
  const [nameVal, ...attrs] = parts;
  if (!nameVal || !nameVal.includes('=')) return null;
  const eqIdx = nameVal.indexOf('=');
  const name = nameVal.slice(0, eqIdx).trim();
  const value = nameVal.slice(eqIdx + 1).trim();
  if (!name) return null;

  const urlObj = new URL(requestUrl);
  const cookie = {
    name,
    value,
    domain: urlObj.hostname.toLowerCase(),
    path: '/',
    expires: null,
    secure: false,
  };

  for (const attr of attrs) {
    const [rawK, ...rest] = attr.split('=');
    const k = rawK.trim().toLowerCase();
    const v = rest.join('=').trim();
    if (k === 'domain' && v) {
      cookie.domain = v.replace(/^\./, '').toLowerCase();
    } else if (k === 'path' && v) {
      cookie.path = v;
    } else if (k === 'expires' && v) {
      const ts = Date.parse(v);
      if (!Number.isNaN(ts)) cookie.expires = ts;
    } else if (k === 'max-age' && v) {
      const sec = Number(v);
      if (!Number.isNaN(sec)) {
        cookie.expires = Date.now() + sec * 1000;
      }
    } else if (k === 'secure') {
      cookie.secure = true;
    }
  }
  return cookie;
}

export async function getCookieHeaderForUrl(groupId, targetUrl) {
  if (!groupId) return '';
  const cookies = await readCookieJar(groupId);
  if (cookies.length === 0) return '';

  const parsed = new URL(targetUrl);
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname || '/';
  const isHttps = parsed.protocol === 'https:';
  const now = Date.now();

  const valid = cookies.filter((c) => {
    if (c.expires && c.expires <= now) return false;
    if (c.secure && !isHttps) return false;
    const domainMatch = host === c.domain || host.endsWith(`.${c.domain}`);
    const pathMatch = pathname.startsWith(c.path || '/');
    return domainMatch && pathMatch;
  });

  return valid.map((c) => `${c.name}=${c.value}`).join('; ');
}

export async function storeCookiesFromResponse(groupId, targetUrl, response) {
  if (!groupId || !response?.headers) return;
  const rawList =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [];
  if (!rawList || rawList.length === 0) return;

  const existing = await readCookieJar(groupId);
  const map = new Map(existing.map((c) => [`${c.domain}|${c.path}|${c.name}`, c]));

  for (const line of rawList) {
    const parsed = parseSetCookieLine(line, targetUrl);
    if (!parsed) continue;
    const key = `${parsed.domain}|${parsed.path}|${parsed.name}`;
    if (parsed.expires && parsed.expires <= Date.now()) {
      map.delete(key);
    } else {
      map.set(key, parsed);
    }
  }

  await writeCookieJar(groupId, Array.from(map.values()).slice(0, 400));
}
