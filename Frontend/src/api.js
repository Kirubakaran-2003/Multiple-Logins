const TOKEN_STORAGE_KEY = 'ml_profile_tokens';
const ACTIVE_PROFILE_KEY = 'ml_active_profile';
const APP_TOKEN_KEY = 'ml_app_token';

const rawApiUrl = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '');
const rawWsUrl = (import.meta.env.VITE_WS_URL || '').trim().replace(/\/+$/, '');

export const API_BASE_URL = rawApiUrl;

export function getWsBaseUrl() {
  if (rawWsUrl) return rawWsUrl;
  if (API_BASE_URL) {
    if (API_BASE_URL.startsWith('https://')) {
      return `wss://${API_BASE_URL.slice('https://'.length)}`;
    }
    if (API_BASE_URL.startsWith('http://')) {
      return `ws://${API_BASE_URL.slice('http://'.length)}`;
    }
    return API_BASE_URL;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}`;
}

export function apiUrl(path) {
  return `${API_BASE_URL}${path}`;
}

export function saveAppToken(token) {
  if (token) {
    sessionStorage.setItem(APP_TOKEN_KEY, token);
  } else {
    sessionStorage.removeItem(APP_TOKEN_KEY);
  }
}

export function getAppToken() {
  return sessionStorage.getItem(APP_TOKEN_KEY) || '';
}

function getTokenMap() {
  try {
    return JSON.parse(sessionStorage.getItem(TOKEN_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

export function saveProfileToken(profileId, token) {
  const map = getTokenMap();
  if (token) {
    map[profileId] = token;
  } else {
    delete map[profileId];
  }
  sessionStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(map));
}

export function getProfileToken(profileId) {
  return getTokenMap()[profileId] || '';
}

export function getStoredProfileId() {
  return localStorage.getItem(ACTIVE_PROFILE_KEY) || 'default';
}

export function setStoredProfileId(profileId) {
  localStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
}

async function apiRequest(path, options = {}) {
  const profileId = options.profileId || getStoredProfileId();
  const token = getProfileToken(profileId);
  const appToken = getAppToken();
  const headers = {
    'Content-Type': 'application/json',
    'X-Profile-Id': profileId,
    ...(appToken ? { 'X-App-Token': appToken } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };

  const res = await fetch(apiUrl(path), {
    ...options,
    credentials: 'include',
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const browserApi = {
  getHealth: () => apiRequest('/api/health'),
  getAuthStatus: () => apiRequest('/api/auth/status'),
  appLogin: (username, password) =>
    apiRequest('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  appLogout: () => apiRequest('/api/auth/logout', { method: 'POST' }),
  changeAppPassword: (currentPassword, newPassword) =>
    apiRequest('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  getProfiles: () => apiRequest('/api/profiles'),
  createProfile: (payload) =>
    apiRequest('/api/profiles', { method: 'POST', body: JSON.stringify(payload) }),
  loginProfile: (profileId, password = '') =>
    apiRequest('/api/profiles/login', {
      method: 'POST',
      body: JSON.stringify({ profileId, password }),
    }),
  deleteProfile: (profileId) =>
    apiRequest(`/api/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' }),

  // Persistent Tab Groups & Isolated Sessions
  getGroups: (profileId) => apiRequest('/api/groups', { profileId }),
  createGroup: (payload, profileId) =>
    apiRequest('/api/groups', { method: 'POST', profileId, body: JSON.stringify(payload) }),
  updateGroup: (groupId, patch, profileId) =>
    apiRequest(`/api/groups/${encodeURIComponent(groupId)}`, {
      method: 'PUT',
      profileId,
      body: JSON.stringify(patch),
    }),
  addTabToGroup: (groupId, tab, profileId) =>
    apiRequest(`/api/groups/${encodeURIComponent(groupId)}/tabs`, {
      method: 'POST',
      profileId,
      body: JSON.stringify(tab),
    }),
  launchGroupContainer: (groupId, url, profileId) =>
    apiRequest(`/api/groups/${encodeURIComponent(groupId)}/launch`, {
      method: 'POST',
      profileId,
      body: JSON.stringify({ url }),
    }),
  launchContainer: (url, containerKey = '', profileId) =>
    apiRequest('/api/containers/launch', {
      method: 'POST',
      profileId,
      body: JSON.stringify({ url, containerKey }),
    }),
  logoutGroupContainer: (groupId, profileId) =>
    apiRequest(`/api/groups/${encodeURIComponent(groupId)}/logout`, {
      method: 'POST',
      profileId,
    }),
  deleteGroup: (groupId, profileId) =>
    apiRequest(`/api/groups/${encodeURIComponent(groupId)}`, {
      method: 'DELETE',
      profileId,
    }),

  getBookmarks: (profileId) => apiRequest('/api/bookmarks', { profileId }),
  addBookmark: (bookmark, profileId) =>
    apiRequest('/api/bookmarks', {
      method: 'POST',
      profileId,
      body: JSON.stringify(bookmark),
    }),
  deleteBookmark: (id, profileId) =>
    apiRequest(`/api/bookmarks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      profileId,
    }),

  getHistory: (q = '', profileId) =>
    apiRequest(`/api/history?q=${encodeURIComponent(q)}`, { profileId }),
  addHistory: (entry, profileId) =>
    apiRequest('/api/history', {
      method: 'POST',
      profileId,
      body: JSON.stringify(entry),
    }),
  clearHistory: (id = '', profileId) =>
    apiRequest(`/api/history${id ? `?id=${encodeURIComponent(id)}` : ''}`, {
      method: 'DELETE',
      profileId,
    }),

  getDownloads: (profileId) => apiRequest('/api/downloads', { profileId }),
  clearDownloads: (profileId) =>
    apiRequest('/api/downloads', { method: 'DELETE', profileId }),

  getSettings: (profileId) => apiRequest('/api/settings', { profileId }),
  updateSettings: (patch, profileId) =>
    apiRequest('/api/settings', {
      method: 'PUT',
      profileId,
      body: JSON.stringify(patch),
    }),

  getSession: (profileId) => apiRequest('/api/session', { profileId }),
  saveSession: (tabs, activeTabId, profileId) =>
    apiRequest('/api/session', {
      method: 'PUT',
      profileId,
      body: JSON.stringify({ tabs, activeTabId }),
    }),

  clearBrowsingData: (options, profileId) =>
    apiRequest('/api/profiles/clear-data', {
      method: 'POST',
      profileId,
      body: JSON.stringify(options),
    }),

  suggest: (q, profileId) =>
    apiRequest(`/api/suggest?q=${encodeURIComponent(q)}`, { profileId }),
  search: (q, engine = 'bing', { type = 'all', page = 1 } = {}, profileId) =>
    apiRequest(
      `/api/search?q=${encodeURIComponent(q)}&engine=${encodeURIComponent(engine)}&type=${encodeURIComponent(type)}&page=${encodeURIComponent(page)}`,
      { profileId }
    ),
  inspectUrl: (url, profileId) =>
    apiRequest(`/api/inspect?url=${encodeURIComponent(url)}`, { profileId }),
};

export function getProxyUrl(targetUrl, { profileId = 'default', groupId = '', safeReader = false } = {}) {
  const appToken = getAppToken();
  const params = new URLSearchParams({
    url: targetUrl,
    profileId,
  });
  if (groupId) params.set('groupId', groupId);
  if (safeReader) params.set('safeReader', '1');
  if (appToken) params.set('appToken', appToken);
  return apiUrl(`/api/proxy?${params.toString()}`);
}

export function getDownloadUrl(targetUrl, profileId = 'default') {
  const token = getProfileToken(profileId);
  const appToken = getAppToken();
  const params = new URLSearchParams({
    url: targetUrl,
    profileId,
  });
  if (token) params.set('token', token);
  if (appToken) params.set('appToken', appToken);
  return apiUrl(`/api/download?${params.toString()}`);
}
