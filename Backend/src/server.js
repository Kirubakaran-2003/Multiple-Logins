import crypto from 'node:crypto';
import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { WebSocketServer } from 'ws';
import {
  attachLiveTabWebSocket,
  getCdpStats,
  stopAllContainers,
  stopContainerProcess,
} from './cdpBridge.js';
import {
  clearGroupSessionData,
  findInstalledBrowserExecutable,
  getContainerStatus,
  launchIsolatedContainer,
} from './containers.js';
import {
  inspectPage,
  isUnproxyableSpaUrl,
  renderBlockedErrorHtml,
  renderDirectLaunchHtml,
  rewriteHtmlForBrowser,
  safeFetch,
  searchWeb,
  suggestWeb,
} from './proxy.js';
import {
  analyzeUrlSafety,
  createRateLimiter,
  hashPassword,
  isDangerousFileExtension,
  securityHeadersMiddleware,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './security.js';
import {
  DEFAULT_SETTINGS,
  getStore,
  mutateStore,
  sanitizeProfileSummary,
  verifyProfileCredentials,
} from './store.js';

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';
const app = express();

const allowedOrigins = String(process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '1mb' }));
app.use(securityHeadersMiddleware);

const apiLimiter = createRateLimiter({ windowMs: 60_000, max: 300 });
const authLimiter = createRateLimiter({ windowMs: 60_000, max: 30 });
app.use('/api', apiLimiter);

async function resolveProfile(req, res, next) {
  try {
    const store = await getStore();
    const requestedId = req.headers['x-profile-id'] || req.query.profileId || store.activeProfileId;
    const profile = store.profiles[requestedId] || store.profiles[store.activeProfileId];

    if (!profile) {
      return res.status(404).json({ error: 'Profile not found.' });
    }

    if (profile.passwordHash) {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : req.query.token;
      const claims = verifySessionToken(token);
      if (!claims || claims.profileId !== profile.id) {
        return res.status(401).json({
          error: 'Profile is locked. Please sign in.',
          locked: true,
          profile: sanitizeProfileSummary(profile),
        });
      }
    }

    req.profileId = profile.id;
    req.profile = profile;
    return next();
  } catch (err) {
    return next(err);
  }
}

function parseCookieMap(cookieHeader = '') {
  const map = {};
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = decodeURIComponent(v);
  }
  return map;
}

function extractAppToken(req) {
  const headerToken = req.headers['x-app-token'];
  if (headerToken) return String(headerToken);
  if (req.query?.appToken) return String(req.query.appToken);
  const cookies = parseCookieMap(req.headers.cookie || '');
  return cookies.ml_app_session || '';
}

function verifyAppRequest(req) {
  const token = extractAppToken(req);
  const claims = verifySessionToken(token);
  if (!claims || claims.scope !== 'app') return null;
  return claims;
}

function requireAppAuth(req, res, next) {
  const claims = verifyAppRequest(req);
  if (!claims) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  req.appUser = claims.username;
  return next();
}

function isLiveContainersSupported() {
  return Boolean(!process.env.VERCEL && findInstalledBrowserExecutable());
}

function buildSessionCookieHeader(req, token, maxAgeSeconds) {
  const isCrossSiteHttps =
    process.env.NODE_ENV === 'production' ||
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').includes('https');
  const attrs = ['HttpOnly', 'Path=/', `Max-Age=${maxAgeSeconds}`];
  if (isCrossSiteHttps) {
    attrs.push('SameSite=None', 'Secure');
  } else {
    attrs.push('SameSite=Lax');
  }
  return `ml_app_session=${encodeURIComponent(token)}; ${attrs.join('; ')}`;
}

app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'Multiple Logins Backend',
    liveContainersSupported: isLiveContainersSupported(),
  });
});

const MEMORY_WARN_MB = Number(process.env.MEMORY_WARN_MB || 380);
const MEMORY_LOG_INTERVAL_MS = 5 * 60_000;
const MEMORY_CHECK_INTERVAL_MS = 60_000;

function getMemorySummary() {
  const mem = process.memoryUsage();
  const toMB = (bytes) => Math.round((bytes / 1024 / 1024) * 10) / 10;
  return {
    rssMB: toMB(mem.rss),
    heapUsedMB: toMB(mem.heapUsed),
    heapTotalMB: toMB(mem.heapTotal),
    externalMB: toMB(mem.external),
    ...getCdpStats(),
  };
}

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'Multiple Logins Backend',
    liveContainersSupported: isLiveContainersSupported(),
    memory: getMemorySummary(),
    timestamp: Date.now(),
  });
});

// ========================
// App Login Gate Authentication
// ========================
app.get('/api/auth/status', (req, res) => {
  const liveContainersSupported = isLiveContainersSupported();
  const claims = verifyAppRequest(req);
  if (!claims) {
    return res.json({ authenticated: false, user: null, liveContainersSupported });
  }
  return res.json({ authenticated: true, user: { username: claims.username }, liveContainersSupported });
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  const store = await getStore();
  const user = store.appUsers?.[username];
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  const token = signSessionToken({ scope: 'app', username: user.username });
  res.setHeader('Set-Cookie', buildSessionCookieHeader(req, token, 60 * 60 * 24 * 7));
  return res.json({
    authenticated: true,
    token,
    user: { username: user.username },
  });
});

app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', buildSessionCookieHeader(req, '', 0));
  res.json({ authenticated: false });
});

app.post('/api/auth/change-password', requireAppAuth, authLimiter, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }

  const store = await getStore();
  const userKey = String(req.appUser || '').toLowerCase();
  const user = store.appUsers?.[userKey];
  if (!user || !verifyPassword(String(currentPassword), user.passwordHash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }

  await mutateStore((s) => {
    s.appUsers[userKey].passwordHash = hashPassword(String(newPassword));
  });

  res.json({ updated: true });
});

app.use('/api', requireAppAuth);

// ========================
// Multi-Profile / Multiple Logins
// ========================
app.get('/api/profiles', async (req, res) => {
  const store = await getStore();
  const list = Object.values(store.profiles).map(sanitizeProfileSummary);
  res.json({
    activeProfileId: store.activeProfileId,
    profiles: list,
  });
});

app.post('/api/profiles', authLimiter, async (req, res) => {
  const { name, email, color, password } = req.body || {};
  const cleanName = String(name || '').trim().slice(0, 32);
  if (!cleanName) {
    return res.status(400).json({ error: 'Profile name is required.' });
  }

  const created = await mutateStore((store) => {
    const id = `profile-${crypto.randomUUID().slice(0, 8)}`;
    const defaultProfile = store.profiles.default;
    const profile = {
      id,
      name: cleanName,
      email: String(
        email || `${cleanName.toLowerCase().replace(/\s+/g, '.')}@multiplelogins.local`
      ).slice(0, 64),
      color: color || '#1a73e8',
      avatarLetter: cleanName.charAt(0).toUpperCase(),
      passwordHash: password ? hashPassword(password) : null,
      createdAt: Date.now(),
      bookmarks: defaultProfile ? defaultProfile.bookmarks.map((b) => ({ ...b })) : [],
      groups: [],
      history: [],
      downloads: [],
      settings: { ...DEFAULT_SETTINGS },
      savedTabs: null,
    };
    store.profiles[id] = profile;
    store.activeProfileId = id;
    return profile;
  });

  const token = created.passwordHash ? signSessionToken({ profileId: created.id }) : null;
  res.status(201).json({
    profile: sanitizeProfileSummary(created),
    token,
  });
});

app.post('/api/profiles/login', authLimiter, async (req, res) => {
  const { profileId, password } = req.body || {};
  const store = await getStore();
  const profile = store.profiles[profileId];
  if (!profile) {
    return res.status(404).json({ error: 'Profile not found.' });
  }
  if (!verifyProfileCredentials(profile, password || '')) {
    return res.status(401).json({ error: 'Incorrect password for this profile.' });
  }

  await mutateStore((s) => {
    s.activeProfileId = profile.id;
  });

  const token = profile.passwordHash ? signSessionToken({ profileId: profile.id }) : null;
  res.json({
    profile: sanitizeProfileSummary(profile),
    token,
  });
});

app.delete('/api/profiles/:id', resolveProfile, async (req, res) => {
  const targetId = req.params.id;
  if (targetId === 'default') {
    return res.status(400).json({ error: 'Cannot delete the default Personal profile.' });
  }
  await mutateStore((store) => {
    delete store.profiles[targetId];
    if (store.activeProfileId === targetId) {
      store.activeProfileId = 'default';
    }
  });
  res.json({ deleted: true });
});

// ========================
// Persistent Tab Groups & Isolated Login Containers
// ========================
app.get('/api/groups', resolveProfile, async (req, res) => {
  const groups = req.profile.groups || [];
  const enriched = await Promise.all(
    groups.map(async (g) => ({
      ...g,
      container: await getContainerStatus(g.id),
    }))
  );
  res.json({ groups: enriched });
});

app.post('/api/groups', resolveProfile, async (req, res) => {
  const { name, color, kind, tab } = req.body || {};
  const cleanName = String(name || '').trim().slice(0, 48);
  if (!cleanName) {
    return res.status(400).json({ error: 'Group name is required.' });
  }

  const group = await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    if (!Array.isArray(p.groups)) p.groups = [];
    const item = {
      id: `grp-${crypto.randomUUID().slice(0, 8)}`,
      name: cleanName,
      color: color || 'blue',
      kind: kind === 'whatsapp' ? 'whatsapp' : 'general',
      collapsed: false,
      loggedIn: kind === 'whatsapp',
      createdAt: Date.now(),
      lastOpenedAt: Date.now(),
      tabs: tab?.url
        ? [
            {
              id: tab.id || `gtab-${crypto.randomUUID().slice(0, 8)}`,
              title: String(tab.title || tab.url).slice(0, 140),
              url: String(tab.url).slice(0, 2048),
              favicon: tab.favicon || '',
            },
          ]
        : [],
    };
    p.groups.push(item);
    return item;
  });

  res.status(201).json({
    group: {
      ...group,
      container: await getContainerStatus(group.id),
    },
  });
});

app.put('/api/groups/:id', resolveProfile, async (req, res) => {
  const { name, color, collapsed, tabs, loggedIn } = req.body || {};
  const updated = await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    const group = (p.groups || []).find((g) => g.id === req.params.id);
    if (!group) return null;

    if (name !== undefined) group.name = String(name).trim().slice(0, 48) || group.name;
    if (color !== undefined) group.color = String(color);
    if (collapsed !== undefined) group.collapsed = Boolean(collapsed);
    if (loggedIn !== undefined) group.loggedIn = Boolean(loggedIn);
    if (Array.isArray(tabs)) {
      group.tabs = tabs.slice(0, 30).map((t) => ({
        id: t.id || `gtab-${crypto.randomUUID().slice(0, 8)}`,
        title: String(t.title || t.url || 'Tab').slice(0, 140),
        url: String(t.url || 'ml://newtab').slice(0, 2048),
        favicon: t.favicon || '',
      }));
    }
    group.lastOpenedAt = Date.now();
    return group;
  });

  if (!updated) return res.status(404).json({ error: 'Group not found.' });
  res.json({
    group: {
      ...updated,
      container: await getContainerStatus(updated.id),
    },
  });
});

app.post('/api/groups/:id/tabs', resolveProfile, async (req, res) => {
  const { title, url, favicon, id } = req.body || {};
  if (!url) return res.status(400).json({ error: 'Tab URL is required.' });

  const updated = await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    const group = (p.groups || []).find((g) => g.id === req.params.id);
    if (!group) return null;
    if (!Array.isArray(group.tabs)) group.tabs = [];

    const existing = group.tabs.find((t) => t.url === url);
    if (!existing) {
      group.tabs.push({
        id: id || `gtab-${crypto.randomUUID().slice(0, 8)}`,
        title: String(title || url).slice(0, 140),
        url: String(url).slice(0, 2048),
        favicon: favicon || '',
      });
    } else if (title) {
      existing.title = String(title).slice(0, 140);
    }
    group.lastOpenedAt = Date.now();
    return group;
  });

  if (!updated) return res.status(404).json({ error: 'Group not found.' });
  res.json({
    group: {
      ...updated,
      container: await getContainerStatus(updated.id),
    },
  });
});

app.post('/api/containers/launch', resolveProfile, async (req, res) => {
  const { url, containerKey } = req.body || {};
  if (!url) return res.status(400).json({ error: 'URL is required.' });
  const key = containerKey || `profile-${req.profileId}`;
  try {
    const launchInfo = await launchIsolatedContainer({ groupId: key, url });
    res.json({ launch: launchInfo, containerKey: key });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not launch window.' });
  }
});

app.post('/api/groups/:id/launch', resolveProfile, async (req, res) => {
  const group = (req.profile.groups || []).find((g) => g.id === req.params.id);
  if (!group) return res.status(404).json({ error: 'Group not found.' });

  const targetUrl =
    req.body?.url ||
    (group.kind === 'whatsapp' ? 'https://web.whatsapp.com' : group.tabs?.[0]?.url || 'https://web.whatsapp.com');

  try {
    const launchInfo = await launchIsolatedContainer({
      groupId: group.id,
      url: targetUrl,
    });

    const updated = await mutateStore((store) => {
      const p = store.profiles[req.profileId];
      const g = (p.groups || []).find((item) => item.id === group.id);
      if (g) {
        g.loggedIn = true;
        g.lastOpenedAt = Date.now();
        if (!g.tabs.some((t) => t.url === launchInfo.url)) {
          g.tabs.push({
            id: `gtab-${crypto.randomUUID().slice(0, 8)}`,
            title: g.kind === 'whatsapp' ? `WhatsApp (${g.name})` : launchInfo.url,
            url: launchInfo.url,
            favicon: g.kind === 'whatsapp' ? 'https://web.whatsapp.com/favicon.ico' : '',
          });
        }
      }
      return g;
    });

    res.json({
      launch: launchInfo,
      group: {
        ...updated,
        container: await getContainerStatus(group.id),
      },
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not launch isolated container.' });
  }
});

app.post('/api/groups/:id/logout', resolveProfile, async (req, res) => {
  const group = (req.profile.groups || []).find((g) => g.id === req.params.id);
  if (!group) return res.status(404).json({ error: 'Group not found.' });

  await stopContainerProcess(group.id);
  await clearGroupSessionData(group.id);
  const updated = await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    const g = (p.groups || []).find((item) => item.id === group.id);
    if (g) g.loggedIn = false;
    return g;
  });

  res.json({
    loggedOut: true,
    group: {
      ...updated,
      container: await getContainerStatus(group.id),
    },
  });
});

app.delete('/api/groups/:id', resolveProfile, async (req, res) => {
  await stopContainerProcess(req.params.id);
  await clearGroupSessionData(req.params.id);
  await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    p.groups = (p.groups || []).filter((g) => g.id !== req.params.id);
  });
  res.json({ deleted: true });
});

// ========================
// Bookmarks
// ========================
app.get('/api/bookmarks', resolveProfile, (req, res) => {
  res.json({ bookmarks: req.profile.bookmarks || [] });
});

app.post('/api/bookmarks', resolveProfile, async (req, res) => {
  const { title, url, favicon, folder } = req.body || {};
  if (!url) return res.status(400).json({ error: 'URL is required.' });

  const bookmark = await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    const existing = p.bookmarks.find((b) => b.url === url);
    if (existing) {
      existing.title = String(title || existing.title).slice(0, 120);
      return existing;
    }
    const item = {
      id: `bm-${crypto.randomUUID().slice(0, 8)}`,
      title: String(title || url).slice(0, 120),
      url: String(url).slice(0, 2048),
      favicon: favicon || '',
      folder: folder || 'Bookmarks Bar',
      createdAt: Date.now(),
    };
    p.bookmarks.unshift(item);
    return item;
  });

  res.status(201).json({ bookmark });
});

app.delete('/api/bookmarks/:id', resolveProfile, async (req, res) => {
  await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    p.bookmarks = p.bookmarks.filter((b) => b.id !== req.params.id);
  });
  res.json({ deleted: true });
});

// ========================
// History
// ========================
app.get('/api/history', resolveProfile, (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim();
  const items = req.profile.history || [];
  const filtered = q
    ? items.filter(
        (item) =>
          item.title.toLowerCase().includes(q) || item.url.toLowerCase().includes(q)
      )
    : items;
  res.json({ history: filtered.slice(0, 250) });
});

app.post('/api/history', resolveProfile, async (req, res) => {
  const { title, url, favicon, isHttps } = req.body || {};
  if (!url || String(url).startsWith('ml://') || String(url).startsWith('chrome://')) {
    return res.json({ skipped: true });
  }

  const entry = await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    const item = {
      id: `hist-${crypto.randomUUID().slice(0, 8)}`,
      title: String(title || url).slice(0, 160),
      url: String(url).slice(0, 2048),
      favicon: favicon || '',
      isHttps: Boolean(isHttps ?? String(url).startsWith('https://')),
      visitedAt: Date.now(),
    };
    p.history.unshift(item);
    if (p.history.length > 500) {
      p.history = p.history.slice(0, 500);
    }
    return item;
  });

  res.status(201).json({ entry });
});

app.delete('/api/history', resolveProfile, async (req, res) => {
  const { id } = req.query;
  await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    if (id) {
      p.history = p.history.filter((h) => h.id !== id);
    } else {
      p.history = [];
    }
  });
  res.json({ cleared: true });
});

// ========================
// Downloads
// ========================
app.get('/api/downloads', resolveProfile, (req, res) => {
  res.json({ downloads: req.profile.downloads || [] });
});

app.delete('/api/downloads', resolveProfile, async (req, res) => {
  await mutateStore((store) => {
    store.profiles[req.profileId].downloads = [];
  });
  res.json({ cleared: true });
});

app.get('/api/download', resolveProfile, async (req, res) => {
  const targetUrl = String(req.query.url || '');
  if (!targetUrl) return res.status(400).json({ error: 'Missing url parameter.' });

  try {
    const settings = req.profile.settings || DEFAULT_SETTINGS;
    const { response, finalUrl, buffer } = await safeFetch(targetUrl, {
      safeBrowsing: settings.safeBrowsing,
      httpsOnly: settings.httpsOnly,
    });
    const parsed = new URL(finalUrl);
    const contentType = response.headers.get('content-type') || 'application/octet-stream';
    const filename = pathFromUrl(parsed, contentType).replace(/[^a-zA-Z0-9._-]/g, '_');

    if (settings.safeBrowsing && isDangerousFileExtension(filename)) {
      return res.status(403).json({
        error: `Safe Browsing blocked potentially dangerous file "${filename}".`,
      });
    }

    await mutateStore((store) => {
      const p = store.profiles[req.profileId];
      p.downloads.unshift({
        id: `dl-${crypto.randomUUID().slice(0, 8)}`,
        filename,
        url: finalUrl,
        size: buffer.byteLength,
        mimeType: contentType.split(';')[0],
        status: 'completed',
        downloadedAt: Date.now(),
      });
      if (p.downloads.length > 100) p.downloads = p.downloads.slice(0, 100);
    });

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename.replaceAll('"', '')}"`);
    res.send(buffer);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Download failed.' });
  }
});

function pathFromUrl(parsedUrl, contentType) {
  const base = parsedUrl.pathname.split('/').filter(Boolean).pop();
  if (base && base.includes('.')) return base.slice(0, 80);
  const ext = contentType.includes('html') ? '.html' : contentType.includes('json') ? '.json' : '.txt';
  return `${parsedUrl.hostname}${ext}`;
}

// ========================
// Settings & Session Tabs
// ========================
app.get('/api/settings', resolveProfile, (req, res) => {
  res.json({ settings: { ...DEFAULT_SETTINGS, ...(req.profile.settings || {}) } });
});

app.put('/api/settings', resolveProfile, async (req, res) => {
  const allowedKeys = Object.keys(DEFAULT_SETTINGS);
  const patch = {};
  for (const key of allowedKeys) {
    if (key in (req.body || {})) {
      patch[key] = req.body[key];
    }
  }

  const updated = await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    p.settings = { ...DEFAULT_SETTINGS, ...p.settings, ...patch };
    return p.settings;
  });

  res.json({ settings: updated });
});

app.get('/api/session', resolveProfile, (req, res) => {
  res.json({ savedTabs: req.profile.savedTabs || null });
});

app.put('/api/session', resolveProfile, async (req, res) => {
  const { tabs, activeTabId } = req.body || {};
  if (!Array.isArray(tabs)) {
    return res.status(400).json({ error: 'tabs array is required.' });
  }
  await mutateStore((store) => {
    store.profiles[req.profileId].savedTabs = {
      tabs: tabs.slice(0, 30),
      activeTabId,
      updatedAt: Date.now(),
    };
  });
  res.json({ saved: true });
});

// ========================
// Web Search, Autocomplete, Inspect & Safe Proxy (with per-group isolated cookies!)
// ========================
app.get('/api/suggest', resolveProfile, async (req, res) => {
  const q = String(req.query.q || '').trim();
  const suggestions = await suggestWeb(q);
  res.json({ query: q, suggestions });
});

app.get('/api/search', resolveProfile, async (req, res) => {
  const q = String(req.query.q || '').trim();
  const engine = String(req.query.engine || req.profile.settings?.searchEngine || 'bing');
  const type = String(req.query.type || 'all');
  const page = Number(req.query.page || 1);
  const payload = await searchWeb(q, engine, { type, page });
  res.json(payload);
});

app.post('/api/profiles/clear-data', resolveProfile, async (req, res) => {
  const { history = false, downloads = false, savedTabs = false } = req.body || {};
  await mutateStore((store) => {
    const p = store.profiles[req.profileId];
    if (history) p.history = [];
    if (downloads) p.downloads = [];
    if (savedTabs) p.savedTabs = null;
  });
  res.json({ cleared: true });
});

app.get('/api/inspect', resolveProfile, async (req, res) => {
  const targetUrl = String(req.query.url || '');
  if (!targetUrl) return res.status(400).json({ error: 'Missing url parameter.' });
  try {
    const settings = req.profile.settings || DEFAULT_SETTINGS;
    const meta = await inspectPage(targetUrl, {
      safeBrowsing: settings.safeBrowsing,
      httpsOnly: settings.httpsOnly,
    });
    res.json({ ...meta, safety: analyzeUrlSafety(meta.url) });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Unable to inspect URL.' });
  }
});

app.get('/api/proxy', async (req, res) => {
  const targetUrl = String(req.query.url || '');
  const groupId = String(req.query.groupId || '').trim() || null;

  if (!targetUrl) {
    return res.status(400).send(
      renderBlockedErrorHtml({
        title: 'No URL Specified',
        code: 'ERR_INVALID_URL',
        message: 'Enter a valid web address in the address bar.',
        url: '',
      })
    );
  }

  if (isUnproxyableSpaUrl(targetUrl)) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Proxied-URL', targetUrl);
    return res.send(renderDirectLaunchHtml(targetUrl));
  }

  let safeBrowsing = true;
  let blockTrackers = true;
  let httpsOnly = false;
  const stripScripts = req.query.safeReader === '1';

  try {
    const store = await getStore();
    const profile = store.profiles[req.query.profileId] || store.profiles[store.activeProfileId];
    if (profile?.settings) {
      safeBrowsing = profile.settings.safeBrowsing ?? true;
      blockTrackers = profile.settings.blockTrackers ?? true;
      httpsOnly = profile.settings.httpsOnly ?? false;
    }
  } catch {
    // Use safe defaults
  }

  try {
    const { response, finalUrl, buffer } = await safeFetch(targetUrl, {
      safeBrowsing,
      httpsOnly,
      groupId,
    });

    const contentType = response.headers.get('content-type') || 'text/html; charset=utf-8';
    res.setHeader('X-Proxied-URL', finalUrl);

    if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
      const rewritten = rewriteHtmlForBrowser(buffer.toString('utf8'), finalUrl, {
        blockTrackers,
        stripScripts,
        groupId,
      });
      res.setHeader('X-Blocked-Trackers', String(rewritten.blockedTrackers || 0));
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.send(rewritten.html);
    }

    res.setHeader('Content-Type', contentType);
    return res.send(buffer);
  } catch (err) {
    const msg = err?.name === 'AbortError' ? 'The site took too long to respond (timed out).' : err.message;
    return res.status(502).send(
      renderBlockedErrorHtml({
        title: "This site can't be reached safely",
        code:
          msg.includes('Safe Browsing') || msg.includes('private') || msg.includes('restricted')
            ? 'ERR_BLOCKED_BY_SAFE_BROWSING'
            : 'ERR_CONNECTION_FAILED',
        message: msg,
        url: targetUrl,
      })
    );
  }
});

app.use((err, req, res, _next) => {
  console.error('Server error:', err);
  res.status(500).json({ error: 'Internal server error.' });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', async (req, socket, head) => {
  try {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (reqUrl.pathname !== '/ws/live') {
      socket.destroy();
      return;
    }

    const appClaims = verifySessionToken(
      reqUrl.searchParams.get('appToken') || parseCookieMap(req.headers.cookie || '').ml_app_session || ''
    );
    if (!appClaims || appClaims.scope !== 'app') {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const tabId = reqUrl.searchParams.get('tabId') || 'tab-default';
    const containerKey = reqUrl.searchParams.get('containerKey') || 'default';
    const targetUrl = reqUrl.searchParams.get('url') || 'https://web.whatsapp.com';
    const profileId = reqUrl.searchParams.get('profileId') || 'default';
    const token = reqUrl.searchParams.get('token') || '';
    const initialWidth = Number(reqUrl.searchParams.get('w') || 1280);
    const initialHeight = Number(reqUrl.searchParams.get('h') || 800);

    const store = await getStore();
    const profile = store.profiles[profileId] || store.profiles[store.activeProfileId];
    if (profile?.passwordHash) {
      const claims = verifySessionToken(token);
      if (!claims || claims.profileId !== profile.id) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    const safeBrowsing = profile?.settings?.safeBrowsing ?? true;
    wss.handleUpgrade(req, socket, head, (ws) => {
      attachLiveTabWebSocket(ws, {
        tabId,
        containerKey,
        url: targetUrl,
        safeBrowsing,
        initialWidth,
        initialHeight,
      });
    });
  } catch {
    socket.destroy();
  }
});

if (!process.env.VERCEL) {
  let lastRoutineLogAt = 0;
  const memoryTimer = setInterval(() => {
    const info = getMemorySummary();
    const now = Date.now();
    if (info.rssMB >= MEMORY_WARN_MB) {
      console.warn(
        `[memory][warn] High memory usage: rss=${info.rssMB}MB heap=${info.heapUsedMB}/${info.heapTotalMB}MB containers=${info.activeContainers}/${info.maxContainers} ws=${info.activeWebSockets}`
      );
      lastRoutineLogAt = now;
    } else if (now - lastRoutineLogAt >= MEMORY_LOG_INTERVAL_MS) {
      console.log(
        `[memory] rss=${info.rssMB}MB heap=${info.heapUsedMB}/${info.heapTotalMB}MB containers=${info.activeContainers}/${info.maxContainers} ws=${info.activeWebSockets}`
      );
      lastRoutineLogAt = now;
    }
  }, MEMORY_CHECK_INTERVAL_MS);
  memoryTimer.unref?.();

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(memoryTimer);
    await stopAllContainers();
    try {
      wss.close();
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 4000).unref?.();
    } catch {
      process.exit(0);
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  server.listen(PORT, HOST, () => {
    console.log(`Multiple Logins Backend running safely on http://${HOST}:${PORT}`);
  });
}

export { app };
export default app;
