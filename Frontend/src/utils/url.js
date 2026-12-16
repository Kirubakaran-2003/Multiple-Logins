export const INTERNAL_PAGES = [
  'ml://newtab',
  'ml://groups',
  'ml://history',
  'ml://bookmarks',
  'ml://downloads',
  'ml://settings',
  'ml://security',
];

export const GROUP_COLORS = {
  blue: '#1a73e8',
  green: '#188038',
  purple: '#9334e6',
  red: '#d93025',
  yellow: '#f29900',
  cyan: '#007b83',
  pink: '#e52592',
  orange: '#e8710a',
};

export function isInternalUrl(url = '') {
  const str = String(url);
  return str.startsWith('ml://') || str.startsWith('chrome://');
}

export function isSearchUrl(url = '') {
  const str = String(url);
  return str.startsWith('ml://search') || str.startsWith('chrome://search');
}

export function isWhatsAppUrl(url = '') {
  try {
    const u = new URL(url);
    return u.hostname === 'web.whatsapp.com' || u.hostname.endsWith('.whatsapp.com');
  } catch {
    return false;
  }
}

const LIVE_HOST_SUFFIXES = [
  'whatsapp.com',
  'youtube.com',
  'google.com',
  'google.co.in',
  'instagram.com',
  'facebook.com',
  'x.com',
  'twitter.com',
  'linkedin.com',
  'github.com',
  'amazon.in',
  'amazon.com',
  'flipkart.com',
];

export function shouldUseLiveSession(url = '', groupId = null) {
  if (!url || isInternalUrl(url)) return false;
  if (groupId) return true;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return LIVE_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

export function getSearchQueryFromUrl(url = '') {
  if (!isSearchUrl(url)) return '';
  try {
    const normalized = url.replace(/^(ml|chrome):\/\//, 'https://ml.local/');
    const parsed = new URL(normalized);
    return parsed.searchParams.get('q') || '';
  } catch {
    return '';
  }
}

export function normalizeInternalScheme(url = '') {
  return String(url).replace(/^chrome:\/\//i, 'ml://');
}

export function normalizeOmniboxInput(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return 'ml://newtab';

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('ml://')) {
    return trimmed;
  }
  if (lower.startsWith('chrome://')) {
    return normalizeInternalScheme(trimmed);
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  if (!trimmed.includes(' ') && /^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }

  return `ml://search?q=${encodeURIComponent(trimmed)}`;
}

export function getUrlDisplayInfo(url = '') {
  const normalized = normalizeInternalScheme(url);
  if (!normalized || normalized === 'ml://newtab') {
    return {
      title: 'New Tab',
      hostname: 'Multiple Logins',
      isInternal: true,
      isHttps: true,
    };
  }

  if (normalized.startsWith('ml://search')) {
    const q = getSearchQueryFromUrl(normalized);
    return {
      title: q ? `${q} - Search` : 'Search',
      hostname: 'Search',
      isInternal: true,
      isHttps: true,
    };
  }

  if (normalized.startsWith('ml://')) {
    const name = normalized.replace('ml://', '').split('?')[0];
    const label = name.charAt(0).toUpperCase() + name.slice(1);
    return {
      title: label,
      hostname: 'Multiple Logins',
      isInternal: true,
      isHttps: true,
    };
  }

  try {
    const parsed = new URL(normalized);
    return {
      title: parsed.hostname,
      hostname: parsed.hostname,
      isInternal: false,
      isHttps: parsed.protocol === 'https:',
    };
  } catch {
    return {
      title: normalized,
      hostname: normalized,
      isInternal: false,
      isHttps: false,
    };
  }
}

export function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Date(ts).toLocaleDateString();
}
