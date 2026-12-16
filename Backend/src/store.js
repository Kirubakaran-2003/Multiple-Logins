import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword, verifyPassword } from './security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

const DEFAULT_BOOKMARKS = [
  {
    id: 'bm-whatsapp',
    title: 'WhatsApp Web',
    url: 'https://web.whatsapp.com',
    favicon: 'https://web.whatsapp.com/favicon.ico',
    folder: 'Bookmarks Bar',
    createdAt: Date.now(),
  },
  {
    id: 'bm-wiki',
    title: 'Wikipedia',
    url: 'https://en.wikipedia.org/wiki/Main_Page',
    favicon: 'https://en.wikipedia.org/favicon.ico',
    folder: 'Bookmarks Bar',
    createdAt: Date.now(),
  },
  {
    id: 'bm-mdn',
    title: 'MDN Web Docs',
    url: 'https://developer.mozilla.org',
    favicon: 'https://developer.mozilla.org/favicon.ico',
    folder: 'Bookmarks Bar',
    createdAt: Date.now(),
  },
  {
    id: 'bm-ddg',
    title: 'DuckDuckGo',
    url: 'https://duckduckgo.com',
    favicon: 'https://duckduckgo.com/favicon.ico',
    folder: 'Bookmarks Bar',
    createdAt: Date.now(),
  },
  {
    id: 'bm-github',
    title: 'GitHub',
    url: 'https://github.com',
    favicon: 'https://github.com/favicon.ico',
    folder: 'Bookmarks Bar',
    createdAt: Date.now(),
  },
];

const DEFAULT_SETTINGS = {
  searchEngine: 'duckduckgo',
  safeBrowsing: true,
  blockTrackers: true,
  strictSandbox: true,
  httpsOnly: false,
  theme: 'light',
  showBookmarksBar: true,
  homePage: 'ml://newtab',
  zoomLevel: 100,
};

function createProfileData(overrides = {}) {
  const id = overrides.id || `profile-${crypto.randomUUID().slice(0, 8)}`;
  return {
    id,
    name: overrides.name || 'Personal',
    email: overrides.email || 'user@multiplelogins.local',
    color: overrides.color || '#1a73e8',
    avatarLetter: (overrides.name || 'P').charAt(0).toUpperCase(),
    passwordHash: overrides.password ? hashPassword(overrides.password) : null,
    isLocked: Boolean(overrides.password),
    createdAt: Date.now(),
    bookmarks: overrides.bookmarks || DEFAULT_BOOKMARKS.map((b) => ({ ...b })),
    groups: overrides.groups || [],
    history: [],
    downloads: [],
    settings: { ...DEFAULT_SETTINGS, ...(overrides.settings || {}) },
    savedTabs: null,
  };
}

function createDefaultAppUsers() {
  return {
    'multiple logins': {
      username: 'Multiple Logins',
      passwordHash: hashPassword('Admin@123'),
      createdAt: Date.now(),
    },
  };
}

function createInitialStore() {
  const personal = createProfileData({
    id: 'default',
    name: 'Personal',
    email: 'personal@multiplelogins.local',
    color: '#1a73e8',
  });
  const work = createProfileData({
    id: 'work',
    name: 'Work',
    email: 'work@multiplelogins.local',
    color: '#188038',
  });

  return {
    activeProfileId: 'default',
    appUsers: createDefaultAppUsers(),
    profiles: {
      [personal.id]: personal,
      [work.id]: work,
    },
  };
}

let writeQueue = Promise.resolve();
let memoryStore = null;

async function persistStore(store) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tempPath = `${STORE_PATH}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(store, null, 2), 'utf8');
  await fs.rename(tempPath, STORE_PATH);
}

export async function getStore() {
  if (memoryStore) return memoryStore;
  try {
    const raw = await fs.readFile(STORE_PATH, 'utf8');
    memoryStore = JSON.parse(raw);
    if (!memoryStore.profiles || Object.keys(memoryStore.profiles).length === 0) {
      memoryStore = createInitialStore();
      await persistStore(memoryStore);
    } else {
      let changed = false;
      if (!memoryStore.appUsers || Object.keys(memoryStore.appUsers).length === 0) {
        memoryStore.appUsers = createDefaultAppUsers();
        changed = true;
      }
      // Ensure newer fields exist on migrated stores
      for (const profile of Object.values(memoryStore.profiles)) {
        if (!Array.isArray(profile.groups)) {
          profile.groups = [];
          changed = true;
        }
        if (profile.settings?.homePage === 'chrome://newtab') {
          profile.settings.homePage = 'ml://newtab';
          changed = true;
        }
      }
      if (changed) await persistStore(memoryStore);
    }
  } catch {
    memoryStore = createInitialStore();
    await persistStore(memoryStore);
  }
  return memoryStore;
}

export function mutateStore(mutator) {
  writeQueue = writeQueue.then(async () => {
    const store = await getStore();
    const result = await mutator(store);
    await persistStore(store);
    return result;
  });
  return writeQueue;
}

export function sanitizeProfileSummary(profile) {
  return {
    id: profile.id,
    name: profile.name,
    email: profile.email,
    color: profile.color,
    avatarLetter: profile.avatarLetter,
    hasPassword: Boolean(profile.passwordHash),
    createdAt: profile.createdAt,
  };
}

export function verifyProfileCredentials(profile, password) {
  if (!profile.passwordHash) return true;
  return verifyPassword(password, profile.passwordHash);
}

export { DEFAULT_SETTINGS };
