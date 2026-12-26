import * as cheerio from 'cheerio';
import { getCookieHeaderForUrl, storeCookiesFromResponse } from './containers.js';
import { validateExternalUrl } from './security.js';

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024; // 8 MB safety cap
const FETCH_TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 5;

const TRACKER_HOSTS = [
  'google-analytics.com',
  'googletagmanager.com',
  'doubleclick.net',
  'googlesyndication.com',
  'connect.facebook.net',
  'hotjar.com',
  'clarity.ms',
  'mixpanel.com',
  'segment.io',
  'scorecardresearch.com',
];

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_MAX = 200;
const SUGGEST_CACHE_TTL_MS = 5 * 60 * 1000;
const SUGGEST_CACHE_MAX = 300;
const searchCache = new Map();
const suggestCache = new Map();

function getCached(map, key, ttlMs) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > ttlMs) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(map, key, value, maxSize) {
  if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, { value, ts: Date.now() });
}

const UNPROXYABLE_SPA_SUFFIXES = [
  'youtube.com',
  'youtu.be',
  'whatsapp.com',
  'google.com',
  'google.co.in',
  'instagram.com',
  'facebook.com',
  'x.com',
  'twitter.com',
  'linkedin.com',
  'netflix.com',
  'spotify.com',
  'amazon.in',
  'amazon.com',
  'flipkart.com',
  'chatgpt.com',
];

export function isUnproxyableSpaUrl(rawUrl = '') {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return UNPROXYABLE_SPA_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

export function renderDirectLaunchHtml(rawUrl = '') {
  let hostLabel = 'this site';
  let safeUrl = 'https://www.google.com/';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      safeUrl = parsed.toString();
      hostLabel = parsed.hostname.replace(/^www\./, '');
    }
  } catch {
    // Keep defaults
  }
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(hostLabel)}</title>
<style>
  body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:#f4f6fb; color:#1f2937; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:24px; box-sizing:border-box; }
  .card { max-width:520px; width:100%; background:#fff; border:1px solid #e5e7eb; border-radius:18px; padding:28px; box-shadow:0 8px 30px rgba(0,0,0,0.06); }
  h1 { margin:0 0 8px; font-size:22px; }
  p { margin:0 0 20px; font-size:14px; line-height:1.6; color:#4b5563; }
  .url { font-size:12px; color:#6b7280; word-break:break-all; margin-bottom:16px; }
  a.btn { display:inline-flex; align-items:center; gap:8px; padding:10px 18px; border-radius:999px; background:#1a73e8; color:#fff; text-decoration:none; font-weight:600; font-size:14px; }
  a.btn:hover { background:#1557b0; }
</style>
</head>
<body>
  <div class="card">
    <h1>${esc(hostLabel)}</h1>
    <div class="url">${esc(safeUrl)}</div>
    <p>This website blocks proxied iframe embedding and requires a full Chromium browser session to load properly. Click below to open it directly in a new tab.</p>
    <a class="btn" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">Open ${esc(hostLabel)} &nearr;</a>
  </div>
  <script>
    try { window.parent.postMessage({ type: 'ML_META', url: ${JSON.stringify(safeUrl)}, title: ${JSON.stringify(hostLabel)} }, '*'); } catch (e) {}
  </script>
</body>
</html>`;
}

export async function safeFetch(rawUrl, options = {}) {
  const {
    safeBrowsing = true,
    httpsOnly = false,
    method = 'GET',
    maxBytes = MAX_RESPONSE_BYTES,
    groupId = null,
    timeoutMs = FETCH_TIMEOUT_MS,
  } = options;

  let currentUrl = rawUrl;
  if (httpsOnly && currentUrl.startsWith('http://')) {
    currentUrl = 'https://' + currentUrl.slice(7);
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const parsed = await validateExternalUrl(currentUrl, { safeBrowsing });

    const headers = { ...BROWSER_HEADERS };
    if (groupId) {
      const cookieHeader = await getCookieHeaderForUrl(groupId, parsed.toString());
      if (cookieHeader) headers.Cookie = cookieHeader;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    let response;
    try {
      response = await fetch(parsed.toString(), {
        method,
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (groupId) {
      await storeCookiesFromResponse(groupId, parsed.toString(), response);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return { response, finalUrl: parsed.toString() };
      }
      currentUrl = new URL(location, parsed).toString();
      if (httpsOnly && currentUrl.startsWith('http://')) {
        currentUrl = 'https://' + currentUrl.slice(7);
      }
      continue;
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      throw new Error(`Response too large (${Math.round(contentLength / 1024 / 1024)} MB). Limit is 8 MB.`);
    }

    const arrayBuf = await response.arrayBuffer();
    if (arrayBuf.byteLength > maxBytes) {
      throw new Error('Response exceeded maximum 8 MB safety limit.');
    }

    return {
      response,
      finalUrl: parsed.toString(),
      buffer: Buffer.from(arrayBuf),
    };
  }

  throw new Error('Too many redirects.');
}

function isTrackerUrl(src) {
  if (!src) return false;
  const lower = src.toLowerCase();
  return TRACKER_HOSTS.some((host) => lower.includes(host));
}

function escapeHtml(text = '') {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function resolveSafeUrl(raw, baseUrl) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('data:')
  ) {
    return null;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

export function rewriteHtmlForBrowser(html, finalUrl, options = {}) {
  const { blockTrackers = true, stripScripts = false, groupId = null } = options;
  const $ = cheerio.load(html);

  $('meta[http-equiv]').each((_, el) => {
    const val = ($(el).attr('http-equiv') || '').toLowerCase();
    if (val === 'content-security-policy' || val === 'x-frame-options') {
      $(el).remove();
    }
  });

  let blockedTrackers = 0;

  if (stripScripts) {
    $('script').remove();
    $('[onclick],[onload],[onerror]').each((_, el) => {
      $(el).removeAttr('onclick').removeAttr('onload').removeAttr('onerror');
    });
  } else if (blockTrackers) {
    $('script[src]').each((_, el) => {
      if (isTrackerUrl($(el).attr('src'))) {
        $(el).remove();
        blockedTrackers += 1;
      }
    });
    $('iframe[src]').each((_, el) => {
      if (isTrackerUrl($(el).attr('src'))) {
        $(el).remove();
        blockedTrackers += 1;
      }
    });
  }

  // Promote lazy-loaded images and strip crossorigin so site images load cleanly
  $('img').each((_, el) => {
    $(el).removeAttr('crossorigin');
    const lazy = $(el).attr('data-src') || $(el).attr('data-lazy-src') || $(el).attr('data-original');
    const curSrc = $(el).attr('src') || '';
    if (lazy && (!curSrc || curSrc.startsWith('data:'))) {
      const absLazy = resolveSafeUrl(lazy, finalUrl);
      if (absLazy) $(el).attr('src', absLazy);
    }
  });

  if ($('head').length === 0) {
    $('html').prepend('<head></head>');
  }

  $('base').remove();
  $('head').prepend(`<base href="${escapeHtml(finalUrl)}">`);

  $('a[href]').each((_, el) => {
    const abs = resolveSafeUrl($(el).attr('href'), finalUrl);
    if (abs) {
      $(el).attr('href', abs);
    }
  });

  $('form').each((_, el) => {
    const action = $(el).attr('action');
    const abs = resolveSafeUrl(action, finalUrl) || finalUrl;
    $(el).attr('action', abs);
  });

  const pageTitle = $('title').first().text().trim() || new URL(finalUrl).hostname;
  const rawIcon =
    $('link[rel="icon"]').attr('href') ||
    $('link[rel="shortcut icon"]').attr('href') ||
    $('link[rel="apple-touch-icon"]').attr('href') ||
    '/favicon.ico';
  const faviconUrl = resolveSafeUrl(rawIcon, finalUrl) || `${new URL(finalUrl).origin}/favicon.ico`;

  const compatScript = `
<script data-ml-compat="true">
(function () {
  var BASE_ORIGIN = ${JSON.stringify(new URL(finalUrl).origin)};
  function makeMemStorage() {
    var store = Object.create(null);
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem: function (k, v) { store[String(k)] = String(v); },
      removeItem: function (k) { delete store[String(k)]; },
      clear: function () { store = Object.create(null); },
      key: function (i) { return Object.keys(store)[i] || null; },
      get length() { return Object.keys(store).length; }
    };
  }
  try {
    void window.localStorage;
  } catch (e) {
    try { Object.defineProperty(window, 'localStorage', { value: makeMemStorage() }); } catch (_) {}
  }
  try {
    void window.sessionStorage;
  } catch (e) {
    try { Object.defineProperty(window, 'sessionStorage', { value: makeMemStorage() }); } catch (_) {}
  }
  try {
    var origPush = history.pushState.bind(history);
    history.pushState = function () {
      try { return origPush.apply(history, arguments); } catch (_) {}
    };
    var origReplace = history.replaceState.bind(history);
    history.replaceState = function () {
      try { return origReplace.apply(history, arguments); } catch (_) {}
    };
  } catch (_) {}
  // Resolve relative fetch/XHR calls against target site's origin
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string' && input.startsWith('/') && !input.startsWith('/api/')) {
          input = BASE_ORIGIN + input;
        }
      } catch (_) {}
      return origFetch(input, init);
    };
  }
})();
</script>`;

  const bridgeScript = `
<script data-ml-bridge="true">
(function () {
  var CURRENT_URL = ${JSON.stringify(finalUrl)};
  var GROUP_ID = ${JSON.stringify(groupId || '')};
  var PAGE_META = {
    type: 'ML_PAGE_META',
    url: CURRENT_URL,
    title: ${JSON.stringify(pageTitle)},
    favicon: ${JSON.stringify(faviconUrl)},
    groupId: GROUP_ID,
    blockedTrackers: ${blockedTrackers}
  };

  function sendMeta() {
    try {
      PAGE_META.title = document.title || PAGE_META.title;
      window.parent.postMessage(PAGE_META, '*');
    } catch (e) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', sendMeta);
  } else {
    sendMeta();
  }
  window.addEventListener('load', sendMeta);

  window.open = function (url) {
    if (url) {
      try {
        var abs = new URL(url, CURRENT_URL).toString();
        window.parent.postMessage({ type: 'ML_NEW_TAB', url: abs }, '*');
      } catch (e) {}
    }
    return null;
  };

  document.addEventListener('click', function (e) {
    var anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!anchor) return;
    var rawHref = anchor.getAttribute('href') || '';
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) {
      return;
    }
    var absUrl;
    try {
      absUrl = new URL(rawHref, CURRENT_URL).toString();
    } catch (err) {
      return;
    }
    e.preventDefault();
    var target = (anchor.getAttribute('target') || '').toLowerCase();
    var openNewTab = target === '_blank' || e.ctrlKey || e.metaKey || e.button === 1;
    window.parent.postMessage({
      type: openNewTab ? 'ML_NEW_TAB' : 'ML_NAVIGATE',
      url: absUrl
    }, '*');
  }, true);

  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.action) return;
    var method = (form.method || 'GET').toUpperCase();
    if (method !== 'GET') return;
    e.preventDefault();
    try {
      var targetUrl = new URL(form.action, CURRENT_URL);
      var formData = new FormData(form);
      formData.forEach(function (val, key) {
        targetUrl.searchParams.set(key, String(val));
      });
      window.parent.postMessage({ type: 'ML_NAVIGATE', url: targetUrl.toString() }, '*');
    } catch (err) {}
  }, true);

  window.addEventListener('message', function (event) {
    if (!event.data || typeof event.data !== 'object') return;
    if (event.data.type === 'ML_FIND' && typeof window.find === 'function') {
      window.find(event.data.query || '', false, Boolean(event.data.backward), true);
    }
  });
})();
</script>`;

  $('head').prepend(compatScript);
  $('head').append(bridgeScript);

  return {
    html: $.html(),
    title: pageTitle,
    favicon: faviconUrl,
    blockedTrackers,
  };
}

export function renderBlockedErrorHtml({ title, code, message, url }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    body {
      font-family: 'Segoe UI', Roboto, Arial, sans-serif;
      background: #f8f9fa;
      color: #202124;
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      max-width: 560px;
      width: 100%;
      background: #fff;
      border-radius: 16px;
      padding: 32px;
      box-shadow: 0 2px 12px rgba(0,0,0,0.08);
      border: 1px solid #e0e3e7;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      border-radius: 999px;
      background: #fce8e6;
      color: #c5221f;
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 16px;
    }
    h1 { font-size: 22px; margin: 0 0 10px; font-weight: 600; }
    p { font-size: 14px; color: #5f6368; line-height: 1.6; margin: 0 0 16px; }
    .url {
      font-family: Consolas, monospace;
      font-size: 12px;
      background: #f1f3f4;
      padding: 10px 12px;
      border-radius: 8px;
      word-break: break-all;
      color: #3c4043;
      margin-bottom: 16px;
    }
    .code { font-size: 12px; color: #80868b; font-weight: 500; letter-spacing: 0.4px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">Multiple Logins Safe Browsing</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    ${url ? `<div class="url">${escapeHtml(url)}</div>` : ''}
    <div class="code">${escapeHtml(code)}</div>
  </div>
</body>
</html>`;
}

export async function inspectPage(rawUrl, options = {}) {
  const { finalUrl, buffer, response } = await safeFetch(rawUrl, options);
  const contentType = response.headers.get('content-type') || '';
  const parsed = new URL(finalUrl);
  let title = parsed.hostname;
  let description = '';
  let favicon = `${parsed.origin}/favicon.ico`;

  if (contentType.includes('text/html') && buffer) {
    const $ = cheerio.load(buffer.toString('utf8'));
    title = $('title').first().text().trim() || parsed.hostname;
    description = $('meta[name="description"]').attr('content') || '';
    const iconHref =
      $('link[rel="icon"]').attr('href') ||
      $('link[rel="shortcut icon"]').attr('href') ||
      '/favicon.ico';
    favicon = resolveSafeUrl(iconHref, finalUrl) || favicon;
  }

  return {
    url: finalUrl,
    hostname: parsed.hostname,
    isHttps: parsed.protocol === 'https:',
    status: response.status,
    contentType,
    title,
    description,
    favicon,
  };
}

function decodeBingTargetUrl(rawHref) {
  if (!rawHref) return '';
  try {
    const parsed = new URL(rawHref);
    if (parsed.hostname.includes('bing.com') && parsed.pathname.startsWith('/ck/')) {
      const u = parsed.searchParams.get('u');
      if (u && u.startsWith('a1')) {
        const decoded = Buffer.from(u.slice(2), 'base64url').toString('utf8');
        if (decoded.startsWith('http://') || decoded.startsWith('https://')) {
          return decoded;
        }
      }
    }
    return rawHref;
  } catch {
    return rawHref;
  }
}

// Safe arithmetic calculator (strict recursive-descent parser, zero eval)
function tryEvaluateMath(expr) {
  const cleaned = String(expr || '').trim().replaceAll('×', '*').replaceAll('÷', '/');
  if (!/^[0-9+\-*/().%\s^]+$/.test(cleaned) || !/[+\-*/%^]/.test(cleaned)) {
    return null;
  }
  const tokens = cleaned.match(/\d+(?:\.\d+)?|[+\-*/()%^]/g);
  if (!tokens) return null;
  let pos = 0;

  function peek() { return tokens[pos]; }
  function consume() { return tokens[pos++]; }

  function parseExpr() {
    let left = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = consume();
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }
  function parseTerm() {
    let left = parsePow();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = consume();
      const right = parsePow();
      if (op === '*') left *= right;
      else if (op === '/') {
        if (right === 0) throw new Error('Division by zero');
        left /= right;
      } else {
        left %= right;
      }
    }
    return left;
  }
  function parsePow() {
    let base = parseFactor();
    if (peek() === '^') {
      consume();
      base = Math.pow(base, parsePow());
    }
    return base;
  }
  function parseFactor() {
    if (peek() === '-') { consume(); return -parseFactor(); }
    if (peek() === '+') { consume(); return parseFactor(); }
    if (peek() === '(') {
      consume();
      const val = parseExpr();
      if (consume() !== ')') throw new Error('Mismatched parens');
      return val;
    }
    const num = Number(consume());
    if (Number.isNaN(num)) throw new Error('Invalid number');
    return num;
  }

  try {
    const val = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(val)) return null;
    return {
      expression: cleaned,
      result: Number.isInteger(val) ? String(val) : String(Number(val.toFixed(6))),
    };
  } catch {
    return null;
  }
}

async function fetchWeatherCard(query) {
  const match = query.match(/weather(?:\s+(?:in|at|for))?\s+([a-zA-Z\s,]+)|([a-zA-Z\s,]+)\s+weather/i);
  const city = (match?.[1] || match?.[2] || '').trim();
  if (!city || city.length > 40) return null;
  try {
    const res = await safeFetch(`https://wttr.in/${encodeURIComponent(city)}?format=j1`, {
      safeBrowsing: false,
      timeoutMs: 2500,
    });
    const data = JSON.parse(res.buffer.toString('utf8'));
    const cur = data.current_condition?.[0];
    const area = data.nearest_area?.[0];
    if (!cur) return null;
    return {
      location: area?.areaName?.[0]?.value
        ? `${area.areaName[0].value}, ${area.country?.[0]?.value || ''}`
        : city,
      tempC: cur.temp_C,
      tempF: cur.temp_F,
      feelsLikeC: cur.FeelsLikeC,
      condition: cur.weatherDesc?.[0]?.value || 'Clear',
      humidity: cur.humidity,
      windKmph: cur.windspeedKmph,
    };
  } catch {
    return null;
  }
}

async function fetchDictionaryCard(query) {
  const m = query.match(/^(?:define|meaning of|definition of)\s+([a-zA-Z-]+)$/i);
  if (!m) return null;
  try {
    const res = await safeFetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(m[1])}`,
      { safeBrowsing: false, timeoutMs: 2500 }
    );
    const arr = JSON.parse(res.buffer.toString('utf8'));
    const entry = arr?.[0];
    const meaning = entry?.meanings?.[0];
    const def = meaning?.definitions?.[0];
    if (!def) return null;
    return {
      word: entry.word,
      phonetic: entry.phonetic || '',
      partOfSpeech: meaning.partOfSpeech || '',
      definition: def.definition,
      example: def.example || '',
    };
  } catch {
    return null;
  }
}

async function fetchWikiKnowledgePanel(query) {
  if (query.length > 70) return null;
  try {
    const openRes = await safeFetch(
      `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=1&namespace=0&format=json`,
      { safeBrowsing: false, timeoutMs: 2500 }
    );
    const openData = JSON.parse(openRes.buffer.toString('utf8'));
    const bestTitle = openData?.[1]?.[0];
    if (!bestTitle) return null;

    const sumRes = await safeFetch(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(bestTitle)}`,
      { safeBrowsing: false, timeoutMs: 2500 }
    );
    const sum = JSON.parse(sumRes.buffer.toString('utf8'));
    if (!sum?.extract || sum.type === 'disambiguation') return null;

    return {
      title: sum.title,
      description: sum.description || '',
      extract: sum.extract,
      thumbnail: sum.thumbnail?.source || '',
      url: sum.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(bestTitle)}`,
    };
  } catch {
    return null;
  }
}

export async function suggestWeb(query) {
  const trimmed = String(query || '').trim();
  if (!trimmed) return [];
  const cacheKey = trimmed.toLowerCase();
  const cached = getCached(suggestCache, cacheKey, SUGGEST_CACHE_TTL_MS);
  if (cached) return cached;

  try {
    const res = await safeFetch(
      `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(trimmed)}`,
      { safeBrowsing: false, timeoutMs: 2500 }
    );
    const data = JSON.parse(res.buffer.toString('utf8'));
    if (Array.isArray(data?.[1])) {
      const suggestions = data[1].slice(0, 8).map((s) => String(s));
      setCached(suggestCache, cacheKey, suggestions, SUGGEST_CACHE_MAX);
      return suggestions;
    }
  } catch {
    // Fallback to DuckDuckGo autocomplete
    try {
      const ddg = await safeFetch(
        `https://duckduckgo.com/ac/?q=${encodeURIComponent(trimmed)}&type=list`,
        { safeBrowsing: false, timeoutMs: 2500 }
      );
      const list = JSON.parse(ddg.buffer.toString('utf8'));
      if (Array.isArray(list?.[1])) {
        const suggestions = list[1].slice(0, 8).map((s) => String(s));
        setCached(suggestCache, cacheKey, suggestions, SUGGEST_CACHE_MAX);
        return suggestions;
      }
    } catch {
      return [];
    }
  }
  return [];
}

async function fetchImagesForQuery(query, limit = 24) {
  const images = [];

  // 1. DuckDuckGo Images (vqd -> i.js) — super accurate & high quality
  try {
    const pageRes = await safeFetch(
      `https://duckduckgo.com/?q=${encodeURIComponent(query)}&iax=images&ia=images`,
      { safeBrowsing: false, timeoutMs: 4500 }
    );
    const pageHtml = pageRes.buffer.toString('utf8');
    const vqdMatch = pageHtml.match(/vqd=["']?([^"'&]+)["']?/);
    if (vqdMatch?.[1]) {
      const ijsRes = await fetch(
        `https://duckduckgo.com/i.js?l=in-en&o=json&q=${encodeURIComponent(query)}&vqd=${encodeURIComponent(vqdMatch[1])}&f=,,,&p=1`,
        {
          headers: {
            ...BROWSER_HEADERS,
            Referer: 'https://duckduckgo.com/',
          },
          signal: AbortSignal.timeout(4500),
        }
      );
      if (ijsRes.ok) {
        const data = await ijsRes.json();
        for (const item of data.results || []) {
          if (images.length >= limit) break;
          if (item.image || item.thumbnail) {
            images.push({
              title: item.title || query,
              img: item.image || item.thumbnail,
              thumb: item.thumbnail || item.image,
              page: item.url || item.image,
              domain: item.url ? new URL(item.url).hostname : '',
            });
          }
        }
      }
    }
  } catch {
    // Fallback to Bing Images below
  }

  // 2. Bing Images with form=HDRSC3&cc=IN (avoids generic carousel bug)
  if (images.length < limit) {
    try {
      const imgRes = await safeFetch(
        `https://www.bing.com/images/search?q=${encodeURIComponent(query)}&form=HDRSC3&cc=IN&first=1`,
        { safeBrowsing: false, timeoutMs: 4500 }
      );
      const $ = cheerio.load(imgRes.buffer.toString('utf8'));
      $('a.iusc').each((_, el) => {
        if (images.length >= limit) return;
        try {
          const m = JSON.parse($(el).attr('m') || '{}');
          const imgUrl = m.murl || m.turl;
          if (imgUrl && !images.some((x) => x.img === imgUrl)) {
            images.push({
              title: m.t || query,
              img: imgUrl,
              thumb: m.turl || m.murl,
              page: m.purl || imgUrl,
              domain: m.purl ? new URL(m.purl).hostname : '',
            });
          }
        } catch {
          // Skip malformed metadata
        }
      });
    } catch {
      // Ignore Bing fallback errors
    }
  }

  return images;
}

function isLikelyOffLanguageSpam(query, title = '', snippet = '') {
  // If query is plain ASCII English, reject CJK spam results occasionally returned by Bing
  if (!/^[\x20-\x7E]+$/.test(query)) return false;
  const combined = `${title} ${snippet}`;
  return /[\u4e00-\u9fff\u3040-\u30ff]/.test(combined);
}

const QUICK_OFFICIAL_SITES = {
  youtube: {
    title: 'YouTube',
    url: 'https://www.youtube.com/',
    snippet: 'Enjoy the videos and music you love, upload original content, and share it all on YouTube.',
  },
  'whatsapp': {
    title: 'WhatsApp Web',
    url: 'https://web.whatsapp.com/',
    snippet: 'Quickly send and receive WhatsApp messages right from your computer.',
  },
  'whatsapp web': {
    title: 'WhatsApp Web',
    url: 'https://web.whatsapp.com/',
    snippet: 'Quickly send and receive WhatsApp messages right from your computer.',
  },
  instagram: {
    title: 'Instagram',
    url: 'https://www.instagram.com/',
    snippet: 'Create an account or log in to Instagram to share photos, reels, and stories.',
  },
  facebook: {
    title: 'Facebook',
    url: 'https://www.facebook.com/',
    snippet: 'Log into Facebook to connect with friends, family, and communities.',
  },
  gmail: {
    title: 'Gmail',
    url: 'https://mail.google.com/',
    snippet: 'Fast, secure email by Google.',
  },
  google: {
    title: 'Google',
    url: 'https://www.google.com/',
    snippet: 'Search the world\'s information, including webpages, images, videos and more.',
  },
  github: {
    title: 'GitHub',
    url: 'https://github.com/',
    snippet: 'Build, ship, and maintain software with GitHub.',
  },
  twitter: {
    title: 'X (formerly Twitter)',
    url: 'https://x.com/',
    snippet: 'See what is happening in the world right now.',
  },
  x: {
    title: 'X (formerly Twitter)',
    url: 'https://x.com/',
    snippet: 'See what is happening in the world right now.',
  },
  amazon: {
    title: 'Amazon India',
    url: 'https://www.amazon.in/',
    snippet: 'Online shopping in India for electronics, books, fashion, and more.',
  },
  flipkart: {
    title: 'Flipkart',
    url: 'https://www.flipkart.com/',
    snippet: 'Online shopping site for mobiles, electronics, furniture, fashion, and groceries.',
  },
  netflix: {
    title: 'Netflix',
    url: 'https://www.netflix.com/',
    snippet: 'Watch TV shows and movies online.',
  },
  linkedin: {
    title: 'LinkedIn',
    url: 'https://www.linkedin.com/',
    snippet: 'Manage your professional identity and build your network.',
  },
  spotify: {
    title: 'Spotify',
    url: 'https://open.spotify.com/',
    snippet: 'Listen to millions of songs and podcasts on Spotify.',
  },
  reddit: {
    title: 'Reddit',
    url: 'https://www.reddit.com/',
    snippet: 'Dive into communities, discussions, and news.',
  },
  wikipedia: {
    title: 'Wikipedia',
    url: 'https://en.wikipedia.org/wiki/Main_Page',
    snippet: 'The free encyclopedia that anyone can edit.',
  },
  chatgpt: {
    title: 'ChatGPT',
    url: 'https://chatgpt.com/',
    snippet: 'AI assistant by OpenAI for writing, coding, and answers.',
  },
};

function canonicalResultKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    let pathname = u.pathname.replace(/\/+$/, '') || '/';
    // Strip locale-only query params like ?gl=IN or ?hl=en so duplicates collapse cleanly
    const params = new URLSearchParams(u.search);
    for (const k of ['gl', 'hl', 'setlang', 'cc', 'utm_source', 'utm_medium', 'utm_campaign', 'ref']) {
      params.delete(k);
    }
    const qs = params.toString();
    return `${host}${pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return String(rawUrl || '').toLowerCase();
  }
}

function matchesQueryRelevance(query, title = '', url = '', snippet = '') {
  const tokens = String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !['the', 'and', 'for', 'with', 'how', 'what', 'who', 'in', 'on', 'to', 'of', 'is', 'at', 'by'].includes(t));
  if (tokens.length === 0) return true;
  const hay = `${title} ${url} ${snippet}`.toLowerCase();
  return tokens.some((tok) => hay.includes(tok));
}

function rankResultsForQuery(query, results) {
  const q = String(query || '').trim().toLowerCase();
  const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
  const scored = results.map((item, idx) => {
    let score = Math.max(0, 30 - idx * 1.5);
    const title = (item.title || '').toLowerCase();
    const snippet = (item.snippet || '').toLowerCase();
    let host = '';
    let pathname = '/';
    try {
      const u = new URL(item.url);
      host = u.hostname.toLowerCase().replace(/^www\./, '');
      pathname = u.pathname;
    } catch {
      // ignore
    }

    const baseDomain = host.split('.')[0] || '';
    if (baseDomain === q.replace(/\s+/g, '') || host === q) {
      score += pathname === '/' ? 120 : 60;
    } else if (tokens.length === 1 && baseDomain.includes(tokens[0])) {
      score += pathname === '/' ? 50 : 25;
    }
    if (title === q) score += 80;
    else if (title.startsWith(q)) score += 30;
    else if (title.includes(q)) score += 18;

    for (const tok of tokens) {
      if (host.includes(tok)) score += 12;
      if (title.includes(tok)) score += 8;
      if (snippet.includes(tok)) score += 3;
    }
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.item);
}

export async function searchWeb(query, engine = 'bing', { type = 'all', page = 1 } = {}) {
  const trimmed = String(query || '').trim();
  const safePage = Math.max(1, Math.min(10, Number(page) || 1));
  if (!trimmed) {
    return {
      query: '',
      engine,
      type,
      page: safePage,
      calculator: null,
      weather: null,
      dictionary: null,
      knowledgePanel: null,
      instantAnswer: null,
      previewImages: [],
      results: [],
      images: [],
      news: [],
      relatedSearches: [],
    };
  }

  const cacheKey = `${type}|${safePage}|${trimmed.toLowerCase()}`;
  const cached = getCached(searchCache, cacheKey, SEARCH_CACHE_TTL_MS);
  if (cached) {
    return { ...cached, engine };
  }

  if (type === 'images') {
    const images = await fetchImagesForQuery(trimmed, 28);
    const payload = { query: trimmed, engine, type, page: safePage, images, results: [], news: [] };
    if (images.length > 0) setCached(searchCache, cacheKey, payload, SEARCH_CACHE_MAX);
    return payload;
  }

  if (type === 'news') {
    const news = [];
    try {
      const newsRes = await safeFetch(
        `https://www.bing.com/news/search?q=${encodeURIComponent(trimmed)}&cc=IN&setlang=en`,
        { safeBrowsing: false, timeoutMs: 4500 }
      );
      const $ = cheerio.load(newsRes.buffer.toString('utf8'));
      $('.news-card, .newsitem').each((_, el) => {
        if (news.length >= 15) return;
        const a = $(el).find('a.title').first();
        const title = a.text().trim();
        const url = a.attr('href') || $(el).attr('data-url') || '';
        const snippet = $(el).find('.snippet').text().trim();
        const source = $(el).find('.source a, .source').first().text().trim();
        if (title && url.startsWith('http')) {
          news.push({ title, url, source, snippet });
        }
      });
    } catch {
      // Ignore news errors
    }
    const payload = { query: trimmed, engine, type, page: safePage, news, results: [], images: [] };
    if (news.length > 0) setCached(searchCache, cacheKey, payload, SEARCH_CACHE_MAX);
    return payload;
  }

  // 'all' tab: fast bounded parallel fetch with deduplication & intent ranking
  const calculator = tryEvaluateMath(trimmed);
  const hasImageIntent =
    safePage === 1 &&
    /\b(image|images|photo|photos|pic|pics|wallpaper|wallpapers|dp|logo|drawing)\b/i.test(trimmed);
  const offset = (safePage - 1) * 10 + 1;
  const results = [];
  const seenKeys = new Set();
  const relatedSearches = [];
  let instantAnswer = null;

  const pushUniqueResult = (item) => {
    const key = canonicalResultKey(item.url);
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    results.push(item);
    return true;
  };

  const [
    ddgHtmlOutcome,
    bingOutcome,
    ddgIaOutcome,
    weatherOutcome,
    dictOutcome,
    wikiPanelOutcome,
    previewImagesOutcome,
  ] = await Promise.allSettled([
    safePage === 1
      ? safeFetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(trimmed)}`, {
          safeBrowsing: false,
          timeoutMs: 4500,
        })
      : Promise.resolve(null),
    safeFetch(
      `https://www.bing.com/search?q=${encodeURIComponent(trimmed)}&first=${offset}&cc=IN&setlang=en`,
      { safeBrowsing: false, timeoutMs: 4500 }
    ),
    safePage === 1
      ? safeFetch(
          `https://api.duckduckgo.com/?q=${encodeURIComponent(trimmed)}&format=json&no_html=1&skip_disambig=1`,
          { safeBrowsing: false, timeoutMs: 2500 }
        )
      : Promise.resolve(null),
    safePage === 1 && /weather/i.test(trimmed) ? fetchWeatherCard(trimmed) : Promise.resolve(null),
    safePage === 1 ? fetchDictionaryCard(trimmed) : Promise.resolve(null),
    safePage === 1 ? fetchWikiKnowledgePanel(trimmed) : Promise.resolve(null),
    hasImageIntent ? fetchImagesForQuery(trimmed, 5) : Promise.resolve([]),
  ]);

  // 1. Add DuckDuckGo organic results first (very high English/intent relevance)
  if (ddgHtmlOutcome.status === 'fulfilled' && ddgHtmlOutcome.value?.buffer) {
    const $ = cheerio.load(ddgHtmlOutcome.value.buffer.toString('utf8'));
    $('.result').each((_, el) => {
      if (results.length >= 10) return;
      const link = $(el).find('a.result__a').first();
      const title = link.text().trim();
      let href = link.attr('href') || '';
      const snippet = $(el).find('.result__snippet').text().trim();

      if (href.includes('uddg=')) {
        try {
          const parsed = new URL(href, 'https://duckduckgo.com');
          href = parsed.searchParams.get('uddg') || href;
        } catch {
          // Keep original href
        }
      }

      if (title && href.startsWith('http') && !isLikelyOffLanguageSpam(trimmed, title, snippet)) {
        try {
          const parsed = new URL(href);
          pushUniqueResult({
            title,
            url: href,
            displayUrl: `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`,
            snippet: snippet || `Visit ${parsed.hostname}`,
            favicon: `${parsed.origin}/favicon.ico`,
          });
        } catch {
          // Skip invalid URL
        }
      }
    });
  }

  // 1b. If DDG HTML returned too few results (e.g. rate-limit / challenge), fall back to DDG Lite
  if (safePage === 1 && results.length < 3) {
    try {
      const liteRes = await safeFetch(
        `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(trimmed)}`,
        { safeBrowsing: false, timeoutMs: 4000 }
      );
      if (liteRes?.buffer) {
        const $ = cheerio.load(liteRes.buffer.toString('utf8'));
        const links = $('a.result-link');
        const snippets = $('td.result-snippet');
        links.each((idx, el) => {
          if (results.length >= 10) return;
          const title = $(el).text().trim();
          let href = $(el).attr('href') || '';
          const snippet = $(snippets[idx]).text().trim();
          if (href.includes('uddg=')) {
            try {
              const parsed = new URL(href, 'https://lite.duckduckgo.com');
              href = parsed.searchParams.get('uddg') || href;
            } catch {
              // Keep original href
            }
          }
          if (title && href.startsWith('http') && !isLikelyOffLanguageSpam(trimmed, title, snippet)) {
            try {
              const parsed = new URL(href);
              pushUniqueResult({
                title,
                url: href,
                displayUrl: `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`,
                snippet: snippet || `Visit ${parsed.hostname}`,
                favicon: `${parsed.origin}/favicon.ico`,
              });
            } catch {
              // Skip invalid URL
            }
          }
        });
      }
    } catch {
      // Ignore DDG Lite fallback errors
    }
  }

  const ddgCountBeforeBing = results.length;

  // 2. Only merge Bing organic results if DuckDuckGo returned fewer than 6 results,
  //    AND strictly verify query-token relevance to block poisoned Bing anti-bot pages.
  if (ddgCountBeforeBing < 6 && bingOutcome.status === 'fulfilled' && bingOutcome.value?.buffer) {
    const $ = cheerio.load(bingOutcome.value.buffer.toString('utf8'));
    $('li.b_algo').each((_, el) => {
      if (results.length >= 12) return;
      const link = $(el).find('h2 a').first();
      const title = link.text().trim();
      const href = decodeBingTargetUrl(link.attr('href') || '');
      const snippet = $(el).find('.b_caption p, p').first().text().trim();

      if (
        title &&
        (href.startsWith('http://') || href.startsWith('https://')) &&
        !isLikelyOffLanguageSpam(trimmed, title, snippet) &&
        matchesQueryRelevance(trimmed, title, href, snippet)
      ) {
        try {
          const parsed = new URL(href);
          pushUniqueResult({
            title,
            url: href,
            displayUrl: `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`,
            snippet: snippet || `Visit ${parsed.hostname}`,
            favicon: `${parsed.origin}/favicon.ico`,
          });
        } catch {
          // Skip invalid URL
        }
      }
    });
  }

  // Extract related searches from Bing only if relevant
  if (bingOutcome.status === 'fulfilled' && bingOutcome.value?.buffer) {
    const $ = cheerio.load(bingOutcome.value.buffer.toString('utf8'));
    $('.b_rs a, .b_rich a').each((_, el) => {
      const txt = $(el).text().trim();
      if (
        txt &&
        txt.length < 60 &&
        relatedSearches.length < 8 &&
        !relatedSearches.includes(txt) &&
        matchesQueryRelevance(trimmed, txt, '', '')
      ) {
        relatedSearches.push(txt);
      }
    });
  }

  // 3. Ensure exact official site appears FIRST for well-known navigation queries (e.g. "youtube")
  if (safePage === 1) {
    const official = QUICK_OFFICIAL_SITES[trimmed.toLowerCase()];
    if (official) {
      const officialKey = canonicalResultKey(official.url);
      const existingIdx = results.findIndex((r) => canonicalResultKey(r.url) === officialKey);
      const parsed = new URL(official.url);
      const cleanOfficial = {
        title: official.title,
        url: official.url,
        displayUrl: `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`,
        snippet: official.snippet,
        favicon: `${parsed.origin}/favicon.ico`,
      };
      if (existingIdx >= 0) {
        results[existingIdx] = cleanOfficial;
      } else {
        seenKeys.add(officialKey);
        results.unshift(cleanOfficial);
      }
    }
  }

  if (ddgIaOutcome.status === 'fulfilled' && ddgIaOutcome.value?.buffer) {
    try {
      const data = JSON.parse(ddgIaOutcome.value.buffer.toString('utf8'));
      if (data.AbstractText) {
        instantAnswer = {
          heading: data.Heading || trimmed,
          text: data.AbstractText,
          source: data.AbstractSource || 'Knowledge Graph',
          url: data.AbstractURL || '',
        };
      }
    } catch {
      // Ignore IA parse error
    }
  }

  if (results.length < 5) {
    try {
      const wikiRes = await safeFetch(
        `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(trimmed)}&limit=6&namespace=0&format=json`,
        { safeBrowsing: false, timeoutMs: 3000 }
      );
      const wikiData = JSON.parse(wikiRes.buffer.toString('utf8'));
      const titles = wikiData[1] || [];
      const descs = wikiData[2] || [];
      const urls = wikiData[3] || [];
      for (let i = 0; i < titles.length; i += 1) {
        const u = urls[i];
        if (u) {
          pushUniqueResult({
            title: `${titles[i]} - Wikipedia`,
            url: u,
            displayUrl: u.replace(/^https?:\/\//, ''),
            snippet: descs[i] || `Wikipedia article about ${titles[i]}.`,
            favicon: 'https://en.wikipedia.org/favicon.ico',
          });
        }
      }
    } catch {
      // Ignore Wiki fallback
    }
  }

  const rankedResults = rankResultsForQuery(trimmed, results);

  const payload = {
    query: trimmed,
    engine,
    type,
    page: safePage,
    calculator,
    weather: weatherOutcome.status === 'fulfilled' ? weatherOutcome.value : null,
    dictionary: dictOutcome.status === 'fulfilled' ? dictOutcome.value : null,
    knowledgePanel: wikiPanelOutcome.status === 'fulfilled' ? wikiPanelOutcome.value : null,
    instantAnswer,
    previewImages: previewImagesOutcome.status === 'fulfilled' ? previewImagesOutcome.value : [],
    results: rankedResults,
    images: [],
    news: [],
    relatedSearches,
  };

  if (rankedResults.length > 0) {
    setCached(searchCache, cacheKey, payload, SEARCH_CACHE_MAX);
  }
  return payload;
}
