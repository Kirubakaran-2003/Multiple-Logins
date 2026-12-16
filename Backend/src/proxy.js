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

export async function safeFetch(rawUrl, options = {}) {
  const {
    safeBrowsing = true,
    httpsOnly = false,
    method = 'GET',
    maxBytes = MAX_RESPONSE_BYTES,
    groupId = null,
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
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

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
      { safeBrowsing: false }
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
      { safeBrowsing: false }
    );
    const openData = JSON.parse(openRes.buffer.toString('utf8'));
    const bestTitle = openData?.[1]?.[0];
    if (!bestTitle) return null;

    const sumRes = await safeFetch(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(bestTitle)}`,
      { safeBrowsing: false }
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
  try {
    const res = await safeFetch(
      `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(trimmed)}`,
      { safeBrowsing: false }
    );
    const data = JSON.parse(res.buffer.toString('utf8'));
    if (Array.isArray(data?.[1])) {
      return data[1].slice(0, 8).map((s) => String(s));
    }
  } catch {
    // Fallback to DuckDuckGo autocomplete
    try {
      const ddg = await safeFetch(
        `https://duckduckgo.com/ac/?q=${encodeURIComponent(trimmed)}&type=list`,
        { safeBrowsing: false }
      );
      const list = JSON.parse(ddg.buffer.toString('utf8'));
      if (Array.isArray(list?.[1])) {
        return list[1].slice(0, 8).map((s) => String(s));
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
      { safeBrowsing: false }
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
        { safeBrowsing: false }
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

  if (type === 'images') {
    const images = await fetchImagesForQuery(trimmed, 28);
    return { query: trimmed, engine, type, page: safePage, images, results: [], news: [] };
  }

  if (type === 'news') {
    const news = [];
    try {
      const newsRes = await safeFetch(
        `https://www.bing.com/news/search?q=${encodeURIComponent(trimmed)}&cc=IN&setlang=en`,
        { safeBrowsing: false }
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
    return { query: trimmed, engine, type, page: safePage, news, results: [], images: [] };
  }

  // 'all' tab: run DDG HTML + Bing + instant enrichments in parallel for maximum accuracy & speed!
  const calculator = tryEvaluateMath(trimmed);
  const hasImageIntent =
    safePage === 1 &&
    /\b(image|images|photo|photos|pic|pics|wallpaper|wallpapers|dp|logo|drawing)\b/i.test(trimmed);
  const offset = (safePage - 1) * 10 + 1;
  const results = [];
  const relatedSearches = [];
  let instantAnswer = null;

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
        })
      : Promise.resolve(null),
    safeFetch(
      `https://www.bing.com/search?q=${encodeURIComponent(trimmed)}&first=${offset}&cc=IN&setlang=en`,
      { safeBrowsing: false }
    ),
    safePage === 1
      ? safeFetch(
          `https://api.duckduckgo.com/?q=${encodeURIComponent(trimmed)}&format=json&no_html=1&skip_disambig=1`,
          { safeBrowsing: false }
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
          if (!results.some((r) => r.url === href)) {
            results.push({
              title,
              url: href,
              displayUrl: `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`,
              snippet: snippet || `Visit ${parsed.hostname}`,
              favicon: `${parsed.origin}/favicon.ico`,
            });
          }
        } catch {
          // Skip invalid URL
        }
      }
    });
  }

  // 2. Merge Bing organic results (and related searches)
  if (bingOutcome.status === 'fulfilled' && bingOutcome.value?.buffer) {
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
        !isLikelyOffLanguageSpam(trimmed, title, snippet)
      ) {
        try {
          const parsed = new URL(href);
          if (!results.some((r) => r.url === href)) {
            results.push({
              title,
              url: href,
              displayUrl: `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`,
              snippet: snippet || `Visit ${parsed.hostname}`,
              favicon: `${parsed.origin}/favicon.ico`,
            });
          }
        } catch {
          // Skip invalid URL
        }
      }
    });

    $('.b_rs a, .b_rich a').each((_, el) => {
      const txt = $(el).text().trim();
      if (txt && txt.length < 60 && relatedSearches.length < 8 && !relatedSearches.includes(txt)) {
        relatedSearches.push(txt);
      }
    });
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
        { safeBrowsing: false }
      );
      const wikiData = JSON.parse(wikiRes.buffer.toString('utf8'));
      const titles = wikiData[1] || [];
      const descs = wikiData[2] || [];
      const urls = wikiData[3] || [];
      for (let i = 0; i < titles.length; i += 1) {
        const u = urls[i];
        if (u && !results.some((r) => r.url === u)) {
          results.push({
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

  return {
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
    results,
    images: [],
    news: [],
    relatedSearches,
  };
}
