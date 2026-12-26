import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  ChevronDown,
  ChevronUp,
  Columns2,
  Download,
  ExternalLink,
  FileDown,
  FolderPlus,
  Globe,
  History,
  Home,
  Layers,
  Lock,
  LogOut,
  MessageCircle,
  MoreVertical,
  Plus,
  RotateCw,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Star,
  VenetianMask,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  browserApi,
  getDownloadUrl,
  getProxyUrl,
  getStoredProfileId,
  saveAppToken,
  setStoredProfileId,
} from './api';
import { GroupModal } from './components/GroupModal';
import {
  BookmarksPage,
  DownloadsPage,
  GroupsPage,
  HistoryPage,
  NewTabPage,
  SearchResultsPage,
  SecurityPage,
  SettingsPage,
} from './components/InternalPages';
import { LiveBrowserViewport } from './components/LiveBrowserViewport';
import { LoginPage, SplashScreen } from './components/LoginGate';
import { ProfileModal } from './components/ProfileModal';
import {
  formatBytes,
  getSearchQueryFromUrl,
  getUrlDisplayInfo,
  GROUP_COLORS,
  INTERNAL_PAGES,
  isInternalUrl,
  isSearchUrl,
  isWhatsAppUrl,
  normalizeInternalScheme,
  normalizeOmniboxInput,
  shouldUseLiveSession,
} from './utils/url';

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

function createTab(url = 'ml://newtab', groupId = null) {
  const normalized = normalizeInternalScheme(url);
  const info = getUrlDisplayInfo(normalized);
  return {
    id: `tab-${Math.random().toString(36).slice(2, 10)}`,
    url: normalized,
    title: info.title,
    favicon: '',
    loading: !isInternalUrl(normalized),
    safeReader: false,
    reloadNonce: 0,
    groupId,
    historyStack: [normalized],
    historyIndex: 0,
  };
}

export default function App() {
  const [splashDone, setSplashDone] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [appUser, setAppUser] = useState(null);
  const [liveContainersSupported, setLiveContainersSupported] = useState(false);

  const [profiles, setProfiles] = useState([]);
  const [activeProfileId, setActiveProfileId] = useState(getStoredProfileId());
  const [isIncognito, setIsIncognito] = useState(false);

  const [tabs, setTabs] = useState(() => [createTab('ml://newtab')]);
  const [activeTabId, setActiveTabId] = useState('');
  const [incognitoTabs, setIncognitoTabs] = useState(() => [createTab('ml://newtab')]);
  const [incognitoActiveId, setIncognitoActiveId] = useState('');
  const [splitTabId, setSplitTabId] = useState(null);

  const [groups, setGroups] = useState([]);
  const [bookmarks, setBookmarks] = useState([]);
  const [history, setHistory] = useState([]);
  const [downloads, setDownloads] = useState([]);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);

  const [omniboxValue, setOmniboxValue] = useState('');
  const [omniboxFocused, setOmniboxFocused] = useState(false);
  const [webSuggestions, setWebSuggestions] = useState([]);

  const [menuOpen, setMenuOpen] = useState(false);
  const [siteInfoOpen, setSiteInfoOpen] = useState(false);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [profilesModalOpen, setProfilesModalOpen] = useState(false);
  const [groupModalState, setGroupModalState] = useState(null); // { tabId, initialTab, defaultKind }
  const [groupBubble, setGroupBubble] = useState(null); // { groupId, x, y }
  const [tabContextMenu, setTabContextMenu] = useState(null); // { tabId, x, y }
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');

  const omniboxRef = useRef(null);
  const iframeRefs = useRef(new Map());
  const liveRefs = useRef(new Map());
  const pillRefs = useRef(new Map());

  const currentTabs = isIncognito ? incognitoTabs : tabs;
  const setCurrentTabs = isIncognito ? setIncognitoTabs : setTabs;
  const currentActiveId = isIncognito ? incognitoActiveId : activeTabId;
  const setCurrentActiveId = isIncognito ? setIncognitoActiveId : setActiveTabId;

  const activeTab = useMemo(
    () => currentTabs.find((t) => t.id === currentActiveId) || currentTabs[0],
    [currentTabs, currentActiveId]
  );

  const splitTab = useMemo(
    () => (splitTabId ? currentTabs.find((t) => t.id === splitTabId && t.id !== activeTab?.id) : null),
    [currentTabs, splitTabId, activeTab?.id]
  );

  const groupsById = useMemo(
    () => new Map(groups.map((g) => [g.id, g])),
    [groups]
  );

  useEffect(() => {
    if (!activeTab && currentTabs.length > 0) {
      setCurrentActiveId(currentTabs[0].id);
    }
  }, [activeTab, currentTabs, setCurrentActiveId]);

  useEffect(() => {
    if (!omniboxFocused && activeTab) {
      if (activeTab.url === 'ml://newtab') {
        setOmniboxValue('');
      } else if (isSearchUrl(activeTab.url)) {
        setOmniboxValue(getSearchQueryFromUrl(activeTab.url));
      } else {
        setOmniboxValue(activeTab.url);
      }
    }
  }, [activeTab, omniboxFocused]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme || 'light');
    document.documentElement.setAttribute('data-incognito', isIncognito ? 'true' : 'false');
  }, [settings.theme, isIncognito]);

  const loadProfilesList = useCallback(async () => {
    try {
      const res = await browserApi.getProfiles();
      setProfiles(res.profiles || []);
      return res;
    } catch {
      return null;
    }
  }, []);

  const refreshGroups = useCallback(async (profileId = activeProfileId) => {
    try {
      const res = await browserApi.getGroups(profileId);
      setGroups(res.groups || []);
    } catch {
      // Ignore transient error
    }
  }, [activeProfileId]);

  const loadProfileData = useCallback(async (profileId) => {
    try {
      const [bmRes, grpRes, histRes, dlRes, setRes, sessRes] = await Promise.all([
        browserApi.getBookmarks(profileId),
        browserApi.getGroups(profileId),
        browserApi.getHistory('', profileId),
        browserApi.getDownloads(profileId),
        browserApi.getSettings(profileId),
        browserApi.getSession(profileId),
      ]);
      setBookmarks(bmRes.bookmarks || []);
      setGroups(grpRes.groups || []);
      setHistory(histRes.history || []);
      setDownloads(dlRes.downloads || []);
      setSettings({ ...DEFAULT_SETTINGS, ...(setRes.settings || {}) });

      if (sessRes.savedTabs?.tabs?.length) {
        const restored = sessRes.savedTabs.tabs.map((t) => {
          const url = normalizeInternalScheme(t.url || 'ml://newtab');
          return {
            ...createTab(url, t.groupId || null),
            id: t.id || `tab-${Math.random().toString(36).slice(2, 10)}`,
            title: t.title || getUrlDisplayInfo(url).title,
            loading: false,
          };
        });
        setTabs(restored);
        setActiveTabId(sessRes.savedTabs.activeTabId || restored[0].id);
      } else {
        const fresh = createTab('ml://newtab');
        setTabs([fresh]);
        setActiveTabId(fresh.id);
      }
      setSplitTabId(null);
    } catch (err) {
      if (err?.status === 401) {
        setProfilesModalOpen(true);
      }
    }
  }, []);

  useEffect(() => {
    const splashTimer = setTimeout(() => setSplashDone(true), 4000);
    browserApi
      .getAuthStatus()
      .then((res) => {
        setLiveContainersSupported(Boolean(res?.liveContainersSupported));
        if (res?.authenticated && res.user) {
          setAppUser(res.user);
        } else {
          setAppUser(null);
        }
      })
      .catch(() => setAppUser(null))
      .finally(() => setAuthChecked(true));
    return () => clearTimeout(splashTimer);
  }, []);

  useEffect(() => {
    if (!appUser) return;
    (async () => {
      const res = await loadProfilesList();
      const chosenId = getStoredProfileId() || res?.activeProfileId || 'default';
      setActiveProfileId(chosenId);
      setStoredProfileId(chosenId);
      await loadProfileData(chosenId);
    })();
  }, [appUser, loadProfilesList, loadProfileData]);

  // Persist open tabs & group links for active profile
  useEffect(() => {
    if (!appUser || isIncognito || !activeProfileId || tabs.length === 0) return;
    const timer = setTimeout(() => {
      const minimalTabs = tabs.map((t) => ({
        id: t.id,
        url: t.url,
        title: t.title,
        groupId: t.groupId || null,
      }));
      browserApi.saveSession(minimalTabs, activeTabId, activeProfileId).catch(() => {});
    }, 700);
    return () => clearTimeout(timer);
  }, [tabs, activeTabId, activeProfileId, isIncognito]);

  const navigateTab = useCallback(
    (rawInput, targetTabId = null) => {
      const nextUrl = normalizeOmniboxInput(rawInput);
      const tabId = targetTabId || activeTab?.id;
      if (!tabId) return;

      const display = getUrlDisplayInfo(nextUrl);
      const internal = isInternalUrl(nextUrl);
      const existingTab = currentTabs.find((t) => t.id === tabId);
      const targetGroupId = existingTab?.groupId || null;

      if (
        liveContainersSupported &&
        existingTab &&
        shouldUseLiveSession(existingTab.url, targetGroupId) &&
        shouldUseLiveSession(nextUrl, targetGroupId)
      ) {
        liveRefs.current.get(tabId)?.navigate(nextUrl);
      }

      setCurrentTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== tabId) return tab;
          const truncated = tab.historyStack.slice(0, tab.historyIndex + 1);
          const shouldPush = truncated[truncated.length - 1] !== nextUrl;
          const nextStack = shouldPush ? [...truncated, nextUrl] : truncated;
          return {
            ...tab,
            url: nextUrl,
            title: isWhatsAppUrl(nextUrl) ? 'WhatsApp Web' : display.title,
            favicon: internal ? '' : tab.favicon,
            loading: !internal,
            historyStack: nextStack,
            historyIndex: nextStack.length - 1,
          };
        })
      );

      setMenuOpen(false);
      setSiteInfoOpen(false);
      setDownloadsOpen(false);
      setTabContextMenu(null);
      setOmniboxFocused(false);

      // Keep group's saved tabs updated when navigating inside a grouped tab
      if (targetGroupId && !isInternalUrl(nextUrl) && !isIncognito) {
        browserApi
          .addTabToGroup(
            targetGroupId,
            { id: tabId, title: display.title, url: nextUrl },
            activeProfileId
          )
          .then((res) => {
            if (res.group) {
              setGroups((prev) => prev.map((g) => (g.id === res.group.id ? res.group : g)));
            }
          })
          .catch(() => {});
      }

      if (!isInternalUrl(nextUrl) && !isIncognito) {
        browserApi
          .addHistory(
            {
              url: nextUrl,
              title: display.title,
              isHttps: nextUrl.startsWith('https://'),
            },
            activeProfileId
          )
          .then((res) => {
            if (res.entry) {
              setHistory((prev) => [res.entry, ...prev].slice(0, 250));
            }
          })
          .catch(() => {});
      }
    },
    [activeTab?.id, activeProfileId, currentTabs, isIncognito, liveContainersSupported, setCurrentTabs]
  );

  const openNewTab = useCallback(
    (url = 'ml://newtab', { afterTabId = null, groupId = null } = {}) => {
      const tab = createTab(url, groupId);
      setCurrentTabs((prev) => {
        if (afterTabId) {
          const idx = prev.findIndex((t) => t.id === afterTabId);
          if (idx !== -1) {
            const copy = [...prev];
            copy.splice(idx + 1, 0, tab);
            return copy;
          }
        }
        if (groupId) {
          let lastSiblingIdx = -1;
          for (let i = 0; i < prev.length; i += 1) {
            if (prev[i].groupId === groupId) lastSiblingIdx = i;
          }
          if (lastSiblingIdx !== -1) {
            const copy = [...prev];
            copy.splice(lastSiblingIdx + 1, 0, tab);
            return copy;
          }
        }
        return [...prev, tab];
      });
      setCurrentActiveId(tab.id);

      if (!isInternalUrl(url) && !isIncognito) {
        const display = getUrlDisplayInfo(url);
        browserApi
          .addHistory({ url, title: display.title, isHttps: url.startsWith('https://') }, activeProfileId)
          .then((res) => {
            if (res.entry) setHistory((prev) => [res.entry, ...prev].slice(0, 250));
          })
          .catch(() => {});
      }
      return tab;
    },
    [activeProfileId, isIncognito, setCurrentActiveId, setCurrentTabs]
  );

  const closeTab = useCallback(
    (tabId, e) => {
      e?.stopPropagation();
      if (splitTabId === tabId) setSplitTabId(null);
      setCurrentTabs((prev) => {
        if (prev.length === 1) {
          const fresh = createTab('ml://newtab');
          setCurrentActiveId(fresh.id);
          return [fresh];
        }
        const idx = prev.findIndex((t) => t.id === tabId);
        const filtered = prev.filter((t) => t.id !== tabId);
        if (tabId === currentActiveId) {
          const nextTab = filtered[Math.min(idx, filtered.length - 1)];
          setCurrentActiveId(nextTab.id);
        }
        return filtered;
      });
    },
    [currentActiveId, setCurrentActiveId, setCurrentTabs, splitTabId]
  );

  const goBack = useCallback(() => {
    if (!activeTab) return;
    if (liveContainersSupported && shouldUseLiveSession(activeTab.url, activeTab.groupId)) {
      const prevUrl = activeTab.historyStack[activeTab.historyIndex - 1];
      if (!prevUrl || shouldUseLiveSession(prevUrl, activeTab.groupId)) {
        liveRefs.current.get(activeTab.id)?.back();
        if (activeTab.historyIndex <= 0) return;
      }
    }
    if (activeTab.historyIndex <= 0) return;
    const nextIdx = activeTab.historyIndex - 1;
    const targetUrl = activeTab.historyStack[nextIdx];
    const display = getUrlDisplayInfo(targetUrl);
    setCurrentTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? {
              ...t,
              url: targetUrl,
              title: display.title,
              loading: !isInternalUrl(targetUrl),
              historyIndex: nextIdx,
            }
          : t
      )
    );
  }, [activeTab, liveContainersSupported, setCurrentTabs]);

  const goForward = useCallback(() => {
    if (!activeTab) return;
    if (liveContainersSupported && shouldUseLiveSession(activeTab.url, activeTab.groupId)) {
      const nextUrl = activeTab.historyStack[activeTab.historyIndex + 1];
      if (!nextUrl || shouldUseLiveSession(nextUrl, activeTab.groupId)) {
        liveRefs.current.get(activeTab.id)?.forward();
        if (activeTab.historyIndex >= activeTab.historyStack.length - 1) return;
      }
    }
    if (activeTab.historyIndex >= activeTab.historyStack.length - 1) return;
    const nextIdx = activeTab.historyIndex + 1;
    const targetUrl = activeTab.historyStack[nextIdx];
    const display = getUrlDisplayInfo(targetUrl);
    setCurrentTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? {
              ...t,
              url: targetUrl,
              title: display.title,
              loading: !isInternalUrl(targetUrl),
              historyIndex: nextIdx,
            }
          : t
      )
    );
  }, [activeTab, setCurrentTabs]);

  const reloadTab = useCallback(() => {
    if (!activeTab) return;
    if (liveContainersSupported && shouldUseLiveSession(activeTab.url, activeTab.groupId)) {
      liveRefs.current.get(activeTab.id)?.reload();
      return;
    }
    setCurrentTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? {
              ...t,
              loading: !isInternalUrl(t.url),
              reloadNonce: t.reloadNonce + 1,
            }
          : t
      )
    );
  }, [activeTab, liveContainersSupported, setCurrentTabs]);

  // Listen to postMessage events from sandboxed proxied web pages
  useEffect(() => {
    const onMessage = (event) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;

      if ((data.type === 'ML_NAVIGATE' || data.type === 'CHROME_NAVIGATE') && data.url) {
        navigateTab(data.url);
      } else if ((data.type === 'ML_NEW_TAB' || data.type === 'CHROME_NEW_TAB') && data.url) {
        openNewTab(data.url, { groupId: activeTab?.groupId || null });
      } else if ((data.type === 'ML_PAGE_META' || data.type === 'CHROME_PAGE_META') && data.url) {
        setCurrentTabs((prev) =>
          prev.map((tab) => {
            if (tab.id !== activeTab?.id) return tab;
            return {
              ...tab,
              title: data.title || tab.title,
              favicon: data.favicon || tab.favicon,
              blockedTrackers: Number(data.blockedTrackers || 0),
              loading: false,
            };
          })
        );
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [activeTab?.id, activeTab?.groupId, navigateTab, openNewTab, setCurrentTabs]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') {
        e.preventDefault();
        openNewTab();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        if (activeTab) closeTab(activeTab.id);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        omniboxRef.current?.focus();
        omniboxRef.current?.select();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFindOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        handleUpdateSettings({ showBookmarksBar: !settings.showBookmarksBar });
      } else if (e.key === 'Escape') {
        setMenuOpen(false);
        setSiteInfoOpen(false);
        setDownloadsOpen(false);
        setTabContextMenu(null);
        setGroupBubble(null);
        setFindOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleUpdateSettings = async (patch) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    if (!isIncognito) {
      try {
        const res = await browserApi.updateSettings(patch, activeProfileId);
        if (res.settings) setSettings(res.settings);
      } catch {
        // Keep optimistic state
      }
    }
  };

  // ========================
  // Group Actions (Chrome-style Inline Tab Groups)
  // ========================
  const reorderTabIntoGroup = useCallback((list, tabId, groupId) => {
    const target = list.find((t) => t.id === tabId);
    if (!target) return list;
    const updatedTarget = { ...target, groupId };
    const without = list.filter((t) => t.id !== tabId);

    // Find last index of any sibling already in this group
    let lastSiblingIdx = -1;
    for (let i = 0; i < without.length; i += 1) {
      if (without[i].groupId === groupId) lastSiblingIdx = i;
    }

    if (lastSiblingIdx === -1) {
      const originalIdx = list.findIndex((t) => t.id === tabId);
      without.splice(Math.min(originalIdx, without.length), 0, updatedTarget);
      return without;
    }

    without.splice(lastSiblingIdx + 1, 0, updatedTarget);
    return without;
  }, []);

  const openGroupBubbleNearPill = useCallback((groupId, fallbackX = 80, fallbackY = 46) => {
    requestAnimationFrame(() => {
      const el = pillRefs.current.get(groupId);
      if (el) {
        const rect = el.getBoundingClientRect();
        setGroupBubble({
          groupId,
          x: Math.min(Math.max(8, rect.left), window.innerWidth - 280),
          y: rect.bottom + 6,
        });
      } else {
        setGroupBubble({
          groupId,
          x: Math.min(Math.max(8, fallbackX), window.innerWidth - 280),
          y: fallbackY,
        });
      }
    });
  }, []);

  const quickCreateGroupForTab = async (tab, menuX = 80, menuY = 46) => {
    const colorKeys = Object.keys(GROUP_COLORS);
    const isWa = isWhatsAppUrl(tab.url);
    const defaultColor = isWa ? 'green' : colorKeys[groups.length % colorKeys.length];
    const defaultName = isWa ? `WhatsApp ${groups.length + 1}` : `Group ${groups.length + 1}`;

    const res = await browserApi.createGroup(
      {
        name: defaultName,
        color: defaultColor,
        kind: isWa ? 'whatsapp' : 'general',
        tab: !isInternalUrl(tab.url)
          ? { id: tab.id, title: tab.title, url: tab.url, favicon: tab.favicon }
          : null,
      },
      activeProfileId
    );
    const created = res.group;
    setGroups((prev) => [...prev, created]);
    setCurrentTabs((prev) => reorderTabIntoGroup(prev, tab.id, created.id));
    setCurrentActiveId(tab.id);
    setTabContextMenu(null);
    openGroupBubbleNearPill(created.id, menuX, menuY);
  };

  const updateGroupInline = async (groupId, patch) => {
    setGroups((prev) => prev.map((g) => (g.id === groupId ? { ...g, ...patch } : g)));
    try {
      const res = await browserApi.updateGroup(groupId, patch, activeProfileId);
      if (res.group) {
        setGroups((prev) => prev.map((g) => (g.id === res.group.id ? res.group : g)));
      }
    } catch {
      // Keep optimistic state
    }
  };

  const handleCreateGroup = async ({ name, color, kind, tab }) => {
    const res = await browserApi.createGroup({ name, color, kind, tab }, activeProfileId);
    const created = res.group;
    setGroups((prev) => [...prev, created]);

    if (groupModalState?.tabId) {
      setCurrentTabs((prev) => reorderTabIntoGroup(prev, groupModalState.tabId, created.id));
    } else if (kind === 'whatsapp') {
      openNewTab('https://web.whatsapp.com', { groupId: created.id });
    } else if (tab?.url) {
      openNewTab(tab.url, { groupId: created.id });
    }
  };

  const assignTabToExistingGroup = async (tabId, groupId) => {
    const tab = currentTabs.find((t) => t.id === tabId);
    if (!tab) return;

    setCurrentTabs((prev) => reorderTabIntoGroup(prev, tabId, groupId));
    if (!isInternalUrl(tab.url)) {
      const res = await browserApi.addTabToGroup(
        groupId,
        { id: tab.id, title: tab.title, url: tab.url, favicon: tab.favicon },
        activeProfileId
      );
      if (res.group) {
        setGroups((prev) => prev.map((g) => (g.id === res.group.id ? res.group : g)));
      }
    }
    setTabContextMenu(null);
  };

  const removeTabFromGroup = (tabId) => {
    setCurrentTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, groupId: null } : t)));
    setTabContextMenu(null);
  };

  const ungroupAllTabs = (groupId) => {
    setCurrentTabs((prev) =>
      prev.map((t) => (t.groupId === groupId ? { ...t, groupId: null } : t))
    );
    setGroupBubble(null);
  };

  const closeGroupTabs = (groupId) => {
    setCurrentTabs((prev) => {
      const remaining = prev.filter((t) => t.groupId !== groupId);
      if (remaining.length === 0) {
        const fresh = createTab('ml://newtab');
        setCurrentActiveId(fresh.id);
        return [fresh];
      }
      if (!remaining.some((t) => t.id === currentActiveId)) {
        setCurrentActiveId(remaining[0].id);
      }
      return remaining;
    });
    setGroupBubble(null);
  };

  const handleOpenGroupTabs = (group, specificUrl = null) => {
    if (specificUrl) {
      openNewTab(specificUrl, { groupId: group.id });
      return;
    }
    const existingTab = currentTabs.find((t) => t.groupId === group.id);
    if (existingTab) {
      setCurrentActiveId(existingTab.id);
      return;
    }
    if (group.tabs && group.tabs.length > 0) {
      let lastTab = null;
      for (const saved of group.tabs) {
        lastTab = openNewTab(saved.url, { groupId: group.id });
      }
      if (lastTab) setCurrentActiveId(lastTab.id);
    } else if (group.kind === 'whatsapp') {
      openNewTab('https://web.whatsapp.com', { groupId: group.id });
    } else {
      openNewTab('ml://newtab', { groupId: group.id });
    }
  };

  const handleLaunchGroupContainer = async (groupId, targetUrl) => {
    const res = await browserApi.launchGroupContainer(groupId, targetUrl, activeProfileId);
    if (res.group) {
      setGroups((prev) => prev.map((g) => (g.id === res.group.id ? res.group : g)));
    }
    return res;
  };

  const handleLogoutGroup = async (groupId) => {
    const res = await browserApi.logoutGroupContainer(groupId, activeProfileId);
    if (res.group) {
      setGroups((prev) => prev.map((g) => (g.id === res.group.id ? res.group : g)));
    }
    setCurrentTabs((prev) =>
      prev.map((t) => (t.groupId === groupId ? { ...t, reloadNonce: t.reloadNonce + 1 } : t))
    );
  };

  const handleDeleteGroup = async (groupId) => {
    await browserApi.deleteGroup(groupId, activeProfileId);
    setGroups((prev) => prev.filter((g) => g.id !== groupId));
    setCurrentTabs((prev) =>
      prev.map((t) => (t.groupId === groupId ? { ...t, groupId: null } : t))
    );
  };

  const toggleGroupCollapse = async (groupId) => {
    const target = groupsById.get(groupId);
    if (!target) return;
    const nextCollapsed = !target.collapsed;
    setGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, collapsed: nextCollapsed } : g))
    );
    browserApi.updateGroup(groupId, { collapsed: nextCollapsed }, activeProfileId).catch(() => {});
  };

  const currentBookmark = useMemo(
    () => bookmarks.find((b) => b.url === activeTab?.url),
    [bookmarks, activeTab?.url]
  );

  const toggleBookmarkCurrent = async () => {
    if (!activeTab || isInternalUrl(activeTab.url)) return;
    if (currentBookmark) {
      await browserApi.deleteBookmark(currentBookmark.id, activeProfileId);
      setBookmarks((prev) => prev.filter((b) => b.id !== currentBookmark.id));
    } else {
      const res = await browserApi.addBookmark(
        {
          title: activeTab.title || activeTab.url,
          url: activeTab.url,
          favicon: activeTab.favicon,
        },
        activeProfileId
      );
      if (res.bookmark) {
        setBookmarks((prev) => [res.bookmark, ...prev]);
      }
    }
  };

  const handleFind = (backward = false) => {
    if (!activeTab) return;
    const frame = iframeRefs.current.get(activeTab.id);
    if (frame?.contentWindow) {
      frame.contentWindow.postMessage({ type: 'ML_FIND', query: findQuery, backward }, '*');
    } else if (typeof window.find === 'function') {
      window.find(findQuery, false, backward, true);
    }
  };

  useEffect(() => {
    const q = omniboxValue.trim();
    if (!omniboxFocused || !q || q.startsWith('http') || q.startsWith('ml://')) {
      setWebSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      browserApi
        .suggest(q, activeProfileId)
        .then((res) => setWebSuggestions(res.suggestions || []))
        .catch(() => setWebSuggestions([]));
    }, 150);
    return () => clearTimeout(timer);
  }, [omniboxValue, omniboxFocused, activeProfileId]);

  const omniboxSuggestions = useMemo(() => {
    const q = omniboxValue.trim().toLowerCase();
    if (!omniboxFocused || !q) return [];
    const list = [];

    for (const page of INTERNAL_PAGES) {
      if (page.includes(q)) {
        list.push({ type: 'internal', title: page, url: page });
      }
    }
    for (const bm of bookmarks) {
      if (bm.title.toLowerCase().includes(q) || bm.url.toLowerCase().includes(q)) {
        list.push({ type: 'bookmark', title: bm.title, url: bm.url });
      }
    }
    for (const h of history) {
      if (
        (h.title.toLowerCase().includes(q) || h.url.toLowerCase().includes(q)) &&
        !list.some((x) => x.url === h.url)
      ) {
        list.push({ type: 'history', title: h.title, url: h.url });
      }
    }
    for (const s of webSuggestions) {
      if (!list.some((x) => x.title.toLowerCase() === s.toLowerCase())) {
        list.push({ type: 'search', title: s, url: s });
      }
    }
    return list.slice(0, 8);
  }, [omniboxValue, omniboxFocused, bookmarks, history, webSuggestions]);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) || {
    id: 'default',
    name: 'Personal',
    color: '#1a73e8',
    avatarLetter: 'P',
  };

  const urlInfo = getUrlDisplayInfo(activeTab?.url);
  const zoomFactor = (settings.zoomLevel || 100) / 100;

  // Shared tab content renderer (used by both normal single pane and Split View!)
  const renderTabViewport = (tab) => {
    if (!tab) return null;

    if (tab.url === 'ml://newtab') {
      return (
        <NewTabPage
          bookmarks={bookmarks}
          profileId={activeProfileId}
          isIncognito={isIncognito}
          onNavigate={(input) => navigateTab(input, tab.id)}
        />
      );
    }

    if (tab.url === 'ml://groups') {
      return (
        <GroupsPage
          groups={groups}
          onCreateGroupClick={() =>
            setGroupModalState({ tabId: null, initialTab: null, defaultKind: 'general' })
          }
          onCreateWhatsAppClick={() =>
            setGroupModalState({ tabId: null, initialTab: null, defaultKind: 'whatsapp' })
          }
          onOpenGroupTabs={handleOpenGroupTabs}
          onLaunchGroupContainer={handleLaunchGroupContainer}
          onLogoutGroup={handleLogoutGroup}
          onDeleteGroup={handleDeleteGroup}
          onAddTabToGroup={async (groupId, newTab) => {
            const res = await browserApi.addTabToGroup(groupId, newTab, activeProfileId);
            if (res.group) {
              setGroups((prev) => prev.map((g) => (g.id === res.group.id ? res.group : g)));
            }
          }}
        />
      );
    }

    if (isSearchUrl(tab.url)) {
      return (
        <SearchResultsPage
          url={tab.url}
          profileId={activeProfileId}
          searchEngine={settings.searchEngine}
          onNavigate={(input) => navigateTab(input, tab.id)}
          onNewTab={(url) => openNewTab(url, { groupId: tab.groupId || null })}
        />
      );
    }

    if (tab.url === 'ml://history') {
      return (
        <HistoryPage
          history={history}
          onNavigate={(url) => navigateTab(url, tab.id)}
          onDeleteItem={async (id) => {
            await browserApi.clearHistory(id, activeProfileId);
            setHistory((prev) => prev.filter((h) => h.id !== id));
          }}
          onClearAll={async () => {
            await browserApi.clearHistory('', activeProfileId);
            setHistory([]);
          }}
        />
      );
    }

    if (tab.url === 'ml://bookmarks') {
      return (
        <BookmarksPage
          bookmarks={bookmarks}
          onNavigate={(url) => navigateTab(url, tab.id)}
          onAddBookmark={async (bm) => {
            const res = await browserApi.addBookmark(bm, activeProfileId);
            if (res.bookmark) setBookmarks((prev) => [res.bookmark, ...prev]);
          }}
          onDeleteBookmark={async (id) => {
            await browserApi.deleteBookmark(id, activeProfileId);
            setBookmarks((prev) => prev.filter((b) => b.id !== id));
          }}
        />
      );
    }

    if (tab.url === 'ml://downloads') {
      return (
        <DownloadsPage
          downloads={downloads}
          profileId={activeProfileId}
          onClearDownloads={async () => {
            await browserApi.clearDownloads(activeProfileId);
            setDownloads([]);
          }}
          onRefreshDownloads={async () => {
            const res = await browserApi.getDownloads(activeProfileId);
            setDownloads(res.downloads || []);
          }}
        />
      );
    }

    if (tab.url === 'ml://settings') {
      return (
        <SettingsPage
          settings={settings}
          onUpdateSettings={handleUpdateSettings}
          onOpenProfiles={() => setProfilesModalOpen(true)}
        />
      );
    }

    if (tab.url === 'ml://security') {
      return (
        <SecurityPage
          settings={settings}
          profileId={activeProfileId}
          onDataCleared={({ history: ch, downloads: cd }) => {
            if (ch) setHistory([]);
            if (cd) setDownloads([]);
          }}
        />
      );
    }

    if (liveContainersSupported && shouldUseLiveSession(tab.url, tab.groupId)) {
      const containerKey = isIncognito
        ? `incognito-${tab.id}`
        : tab.groupId || `profile-${activeProfileId}`;

      return (
        <LiveBrowserViewport
          key={`${tab.id}-${containerKey}`}
          ref={(el) => {
            if (el) liveRefs.current.set(tab.id, el);
            else liveRefs.current.delete(tab.id);
          }}
          tabId={tab.id}
          containerKey={containerKey}
          profileId={activeProfileId}
          initialUrl={tab.url}
          onLoadingChange={(isLoading) => {
            setCurrentTabs((prev) =>
              prev.map((t) => (t.id === tab.id ? { ...t, loading: isLoading } : t))
            );
          }}
          onMeta={({ url: liveUrl, title: liveTitle }) => {
            setCurrentTabs((prev) =>
              prev.map((t) => {
                if (t.id !== tab.id) return t;
                return {
                  ...t,
                  url: liveUrl || t.url,
                  title: liveTitle || t.title,
                  loading: false,
                };
              })
            );
          }}
        />
      );
    }

    if (!liveContainersSupported && isWhatsAppUrl(tab.url)) {
      return (
        <div className="internal-page">
          <div className="container-hero">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
              <div
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 14,
                  background: 'rgba(24, 128, 56, 0.14)',
                  color: '#188038',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <MessageCircle size={26} />
              </div>
              <div>
                <h2 style={{ margin: 0, fontSize: 20 }}>WhatsApp Web</h2>
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  Cloud Serverless Mode
                </div>
              </div>
            </div>
            <p style={{ fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 18 }}>
              WhatsApp Web blocks cloud iframe embedding and requires an isolated local browser
              container for simultaneous multi-number logins. Run Multiple Logins locally for full
              in-tab WhatsApp multi-login streaming, or open WhatsApp Web directly in a new tab:
            </p>
            <button
              type="button"
              className="pill-btn primary"
              onClick={() => window.open(tab.url, '_blank', 'noopener,noreferrer')}
            >
              <ExternalLink size={15} /> Open WhatsApp Web
            </button>
          </div>
        </div>
      );
    }

    if (!liveContainersSupported && !isWhatsAppUrl(tab.url) && shouldUseLiveSession(tab.url, tab.groupId)) {
      let hostLabel = tab.url;
      try {
        hostLabel = new URL(tab.url).hostname.replace(/^www\./, '');
      } catch {
        // Keep raw URL
      }
      return (
        <div className="internal-page">
          <div className="container-hero">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
              <div
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 14,
                  background: 'rgba(26, 115, 232, 0.12)',
                  color: 'var(--accent)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Globe size={24} />
              </div>
              <div>
                <h2 style={{ margin: 0, fontSize: 20 }}>{hostLabel}</h2>
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  Direct launch required in serverless mode
                </div>
              </div>
            </div>
            <p style={{ fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 18 }}>
              <strong>{hostLabel}</strong> cannot run properly inside a proxied iframe in cloud
              serverless mode. Open it directly in a new browser tab, or connect the Render/local
              Chromium backend for full in-tab browsing.
            </p>
            <button
              type="button"
              className="pill-btn primary"
              onClick={() => window.open(tab.url, '_blank', 'noopener,noreferrer')}
            >
              <ExternalLink size={15} /> Open {hostLabel}
            </button>
          </div>
        </div>
      );
    }

    return (
      <iframe
        key={`${tab.id}-${tab.reloadNonce}-${tab.groupId || 'none'}`}
        ref={(el) => {
          if (el) iframeRefs.current.set(tab.id, el);
          else iframeRefs.current.delete(tab.id);
        }}
        title={tab.title}
        className="webview-frame"
        style={
          zoomFactor !== 1
            ? {
                width: `${100 / zoomFactor}%`,
                height: `${100 / zoomFactor}%`,
                transform: `scale(${zoomFactor})`,
              }
            : undefined
        }
        sandbox={
          settings.strictSandbox
            ? 'allow-scripts allow-forms'
            : 'allow-scripts allow-forms allow-same-origin'
        }
        src={getProxyUrl(tab.url, {
          profileId: activeProfileId,
          groupId: tab.groupId || '',
          safeReader: tab.safeReader,
        })}
        onLoad={() => {
          setCurrentTabs((prev) =>
            prev.map((t) => (t.id === tab.id ? { ...t, loading: false } : t))
          );
        }}
      />
    );
  };

  // Build Chrome-style contiguous clusters for grouped tabs + ungrouped tabs
  const tabStripClusters = useMemo(() => {
    const clusters = [];
    const groupClusterMap = new Map();

    for (const tab of currentTabs) {
      const grp = tab.groupId ? groupsById.get(tab.groupId) : null;
      if (grp) {
        let cluster = groupClusterMap.get(grp.id);
        if (!cluster) {
          cluster = { type: 'group', group: grp, tabs: [] };
          groupClusterMap.set(grp.id, cluster);
          clusters.push(cluster);
        }
        cluster.tabs.push(tab);
      } else {
        clusters.push({ type: 'single', tab });
      }
    }
    return clusters;
  }, [currentTabs, groupsById]);

  const contextTab = tabContextMenu
    ? currentTabs.find((t) => t.id === tabContextMenu.tabId)
    : null;

  const bubbleGroup = groupBubble ? groupsById.get(groupBubble.groupId) : null;

  const renderSingleTab = (tab, group = null) => {
    const isActive = tab.id === activeTab?.id;
    const groupHex = group ? GROUP_COLORS[group.color] || '#1a73e8' : null;
    return (
      <div
        key={tab.id}
        role="tab"
        aria-selected={isActive}
        className={`chrome-tab ${isActive ? 'active' : ''} ${group ? 'grouped' : ''}`}
        style={groupHex ? { '--group-color': groupHex } : undefined}
        onClick={() => setCurrentActiveId(tab.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setGroupBubble(null);
          setTabContextMenu({
            tabId: tab.id,
            x: Math.min(e.clientX, window.innerWidth - 260),
            y: Math.min(e.clientY, window.innerHeight - 300),
          });
        }}
        title={`${tab.title} (Right-click for group & tab options)`}
      >
        {tab.loading ? (
          <span className="tab-spinner" />
        ) : isWhatsAppUrl(tab.url) ? (
          <MessageCircle size={15} color="#188038" style={{ flexShrink: 0 }} />
        ) : tab.favicon ? (
          <img
            src={tab.favicon}
            alt=""
            className="tab-favicon"
            onError={(e) => {
              e.currentTarget.style.display = 'none';
            }}
          />
        ) : (
          <Globe size={15} style={{ flexShrink: 0, opacity: 0.75 }} />
        )}
        <span className="tab-title">{tab.title}</span>
        <button
          type="button"
          className="tab-close"
          aria-label="Close tab"
          onClick={(e) => closeTab(tab.id, e)}
        >
          <X size={13} />
        </button>
      </div>
    );
  };

  if (!splashDone || !authChecked) {
    return <SplashScreen />;
  }

  if (!appUser) {
    return <LoginPage onSuccess={(user) => setAppUser(user)} />;
  }

  return (
    <div
      className="chrome-shell"
      onClick={() => {
        if (menuOpen) setMenuOpen(false);
        if (siteInfoOpen) setSiteInfoOpen(false);
        if (downloadsOpen) setDownloadsOpen(false);
        if (tabContextMenu) setTabContextMenu(null);
        if (groupBubble) setGroupBubble(null);
      }}
    >
      {/* 1. Tab Strip with Contiguous Chrome Tab Groups */}
      <header className="tabstrip">
        <div className="tabstrip-tabs">
          {tabStripClusters.map((cluster) => {
            if (cluster.type === 'single') {
              return renderSingleTab(cluster.tab, null);
            }

            const g = cluster.group;
            const hex = GROUP_COLORS[g.color] || '#1a73e8';
            const visibleTabs = g.collapsed
              ? cluster.tabs.filter((t) => t.id === activeTab?.id)
              : cluster.tabs;

            return (
              <div
                key={`cluster-${g.id}`}
                className="tab-group-cluster"
                style={{ '--group-color': hex }}
              >
                <button
                  ref={(el) => {
                    if (el) pillRefs.current.set(g.id, el);
                    else pillRefs.current.delete(g.id);
                  }}
                  type="button"
                  className="tab-group-pill"
                  style={{ background: hex }}
                  title={`${g.name} — Left-click to ${g.collapsed ? 'expand' : 'collapse'}, Right-click to edit group`}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleGroupCollapse(g.id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setTabContextMenu(null);
                    openGroupBubbleNearPill(g.id, e.clientX, e.clientY);
                  }}
                >
                  <span>{g.name}</span>
                </button>
                {visibleTabs.map((tab) => renderSingleTab(tab, g))}
              </div>
            );
          })}
          <button
            type="button"
            className="new-tab-btn"
            title="New Tab (Ctrl+T)"
            onClick={() => openNewTab()}
          >
            <Plus size={18} />
          </button>
        </div>

        {isIncognito && (
          <button
            type="button"
            className="incognito-pill"
            style={{ border: 'none', cursor: 'pointer' }}
            onClick={() => setIsIncognito(false)}
            title="Exit Incognito Mode"
          >
            <VenetianMask size={14} /> Incognito &times;
          </button>
        )}
      </header>

      {/* 2. Navigation Toolbar & Omnibox */}
      <div className="toolbar" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="nav-btn"
          title="Back"
          disabled={!activeTab || activeTab.historyIndex <= 0}
          onClick={goBack}
        >
          <ArrowLeft size={17} />
        </button>
        <button
          type="button"
          className="nav-btn"
          title="Forward"
          disabled={!activeTab || activeTab.historyIndex >= activeTab.historyStack.length - 1}
          onClick={goForward}
        >
          <ArrowRight size={17} />
        </button>
        <button type="button" className="nav-btn" title="Reload" onClick={reloadTab}>
          <RotateCw size={16} />
        </button>
        <button
          type="button"
          className="nav-btn"
          title="Home"
          onClick={() => navigateTab(settings.homePage || 'ml://newtab')}
        >
          <Home size={16} />
        </button>

        {/* Omnibox */}
        <div className="omnibox-wrap">
          <form
            className="omnibox"
            onSubmit={(e) => {
              e.preventDefault();
              navigateTab(omniboxValue);
              omniboxRef.current?.blur();
            }}
          >
            <button
              type="button"
              className={`site-security-btn ${
                urlInfo.isInternal ? '' : urlInfo.isHttps ? 'secure' : 'insecure'
              }`}
              title="View site information & security"
              onClick={() => {
                setSiteInfoOpen((v) => !v);
                setMenuOpen(false);
                setDownloadsOpen(false);
              }}
            >
              {urlInfo.isInternal ? (
                <Search size={14} />
              ) : urlInfo.isHttps ? (
                <Lock size={14} />
              ) : (
                <AlertTriangle size={14} />
              )}
            </button>

            <input
              ref={omniboxRef}
              type="text"
              className="omnibox-input"
              value={omniboxValue}
              placeholder="Search the web or type a URL"
              onFocus={(e) => {
                setOmniboxFocused(true);
                e.target.select();
              }}
              onBlur={() => {
                setTimeout(() => setOmniboxFocused(false), 150);
              }}
              onChange={(e) => setOmniboxValue(e.target.value)}
            />

            {!urlInfo.isInternal && (
              <button
                type="button"
                className={`omnibox-action ${currentBookmark ? 'bookmarked' : ''}`}
                title={currentBookmark ? 'Remove bookmark' : 'Bookmark this tab'}
                onClick={toggleBookmarkCurrent}
              >
                <Star size={16} fill={currentBookmark ? 'currentColor' : 'none'} />
              </button>
            )}
          </form>

          {omniboxSuggestions.length > 0 && (
            <div className="omnibox-suggestions">
              {omniboxSuggestions.map((s) => (
                <button
                  key={s.url}
                  type="button"
                  className="suggestion-row"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    navigateTab(s.url);
                  }}
                >
                  {s.type === 'bookmark' ? (
                    <Star size={14} color="var(--accent)" />
                  ) : s.type === 'history' ? (
                    <History size={14} color="var(--text-muted)" />
                  ) : s.type === 'search' ? (
                    <Search size={14} color="var(--text-muted)" />
                  ) : (
                    <Globe size={14} color="var(--text-muted)" />
                  )}
                  <span>{s.title}</span>
                  {s.type !== 'search' && <span className="suggestion-sub">{s.url}</span>}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right Toolbar Actions */}
        <div className="toolbar-actions">
          <button
            type="button"
            className="pill-btn"
            style={{ height: 30, padding: '0 10px' }}
            title="View Saved Groups & Multi-Account Logins"
            onClick={() => navigateTab('ml://groups')}
          >
            <Layers size={14} />
            <span>Groups ({groups.length})</span>
          </button>

          {!urlInfo.isInternal && activeTab && (
            <button
              type="button"
              className="nav-btn"
              title="Open this site in an isolated browser window"
              onClick={() => {
                if (activeTab.groupId) {
                  handleLaunchGroupContainer(activeTab.groupId, activeTab.url).catch(() => {});
                } else {
                  browserApi
                    .launchContainer(activeTab.url, `profile-${activeProfileId}`, activeProfileId)
                    .catch(() => {});
                }
              }}
            >
              <ExternalLink size={16} />
            </button>
          )}

          <button
            type="button"
            className={`nav-btn ${activeTab?.safeReader ? 'active' : ''}`}
            title="Toggle Safe Reader (No-JS mode for untrusted sites)"
            onClick={() => {
              if (!activeTab) return;
              setCurrentTabs((prev) =>
                prev.map((t) =>
                  t.id === activeTab.id
                    ? { ...t, safeReader: !t.safeReader, reloadNonce: t.reloadNonce + 1 }
                    : t
                )
              );
            }}
          >
            <ShieldCheck size={17} />
          </button>

          <button
            type="button"
            className="nav-btn"
            title="Downloads"
            onClick={() => {
              setDownloadsOpen((v) => !v);
              setMenuOpen(false);
              setSiteInfoOpen(false);
            }}
          >
            <Download size={17} />
          </button>

          <button
            type="button"
            className="profile-pill-btn"
            title="Profiles & Multiple Logins"
            onClick={() => setProfilesModalOpen(true)}
          >
            <span
              className="profile-avatar"
              style={{ background: isIncognito ? '#5f6368' : activeProfile.color }}
            >
              {isIncognito ? <VenetianMask size={13} /> : activeProfile.avatarLetter}
            </span>
            <span>{isIncognito ? 'Incognito' : activeProfile.name}</span>
          </button>

          <button
            type="button"
            className="nav-btn"
            title="Menu"
            onClick={() => {
              setMenuOpen((v) => !v);
              setDownloadsOpen(false);
              setSiteInfoOpen(false);
            }}
          >
            <MoreVertical size={17} />
          </button>
        </div>
      </div>

      {/* 3. Bookmarks & Saved Groups Quick Bar */}
      {settings.showBookmarksBar && (
        <div className="bookmarks-bar">
          {bookmarks.map((bm) => (
            <button
              key={bm.id}
              type="button"
              className="bookmark-chip"
              title={bm.url}
              onClick={() => navigateTab(bm.url)}
            >
              {bm.favicon ? (
                <img
                  src={bm.favicon}
                  alt=""
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />
              ) : (
                <Globe size={13} />
              )}
              <span>{bm.title}</span>
            </button>
          ))}
        </div>
      )}

      {/* Tab Right-Click Context Menu */}
      {tabContextMenu && contextTab && (
        <div
          className="tab-context-menu"
          style={{ left: tabContextMenu.x, top: tabContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              openNewTab('ml://newtab', { afterTabId: contextTab.id });
              setTabContextMenu(null);
            }}
          >
            <Plus size={15} /> New tab to the right
          </button>

          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              if (currentTabs.length < 2) {
                const partner = openNewTab('ml://newtab', { afterTabId: contextTab.id });
                setSplitTabId(partner.id);
              } else {
                const other = currentTabs.find((t) => t.id !== contextTab.id);
                setCurrentActiveId(contextTab.id);
                setSplitTabId(other ? other.id : null);
              }
              setTabContextMenu(null);
            }}
          >
            <Columns2 size={15} /> Add tab to new split view
          </button>

          <button
            type="button"
            className="context-menu-item"
            onClick={() => quickCreateGroupForTab(contextTab, tabContextMenu.x, tabContextMenu.y)}
          >
            <FolderPlus size={15} /> Add tab to new group
          </button>

          {groups.length > 0 && (
            <div className="context-menu-sub">
              <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '4px 8px' }}>
                Add to saved group:
              </div>
              {groups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  className="context-menu-item"
                  style={{ padding: '6px 10px', fontSize: 12.5 }}
                  onClick={() => assignTabToExistingGroup(contextTab.id, g.id)}
                >
                  <span
                    style={{
                      width: 9,
                      height: 9,
                      borderRadius: '50%',
                      background: GROUP_COLORS[g.color] || '#1a73e8',
                    }}
                  />
                  <span>{g.name}</span>
                </button>
              ))}
            </div>
          )}

          {contextTab.groupId && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => removeTabFromGroup(contextTab.id)}
            >
              <LogOut size={15} /> Remove from group
            </button>
          )}

          <button
            type="button"
            className="context-menu-item"
            onClick={async () => {
              if (!isInternalUrl(contextTab.url) && contextTab.groupId) {
                try {
                  await handleLaunchGroupContainer(contextTab.groupId, contextTab.url);
                } catch {
                  window.open(contextTab.url, '_blank', 'noopener,noreferrer');
                }
              } else if (!isInternalUrl(contextTab.url)) {
                window.open(contextTab.url, '_blank', 'noopener,noreferrer');
              } else {
                window.open(window.location.href, '_blank', 'noopener,noreferrer');
              }
              setTabContextMenu(null);
            }}
          >
            <ExternalLink size={15} /> Move tab to new window
          </button>

          <div className="menu-divider" />
          <button
            type="button"
            className="context-menu-item"
            style={{ color: 'var(--danger)' }}
            onClick={() => {
              closeTab(contextTab.id);
              setTabContextMenu(null);
            }}
          >
            <X size={15} /> Close tab
          </button>
        </div>
      )}

      {/* 4. Site Info Popover */}
      {siteInfoOpen && activeTab && (
        <div className="popover-menu popover-left" onClick={(e) => e.stopPropagation()}>
          <div style={{ padding: '6px 10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, marginBottom: 4 }}>
              {urlInfo.isInternal || urlInfo.isHttps ? (
                <ShieldCheck size={17} color="var(--success)" />
              ) : (
                <AlertTriangle size={17} color="var(--warning)" />
              )}
              <span>
                {urlInfo.isInternal
                  ? 'Internal Multiple Logins Page'
                  : urlInfo.isHttps
                  ? 'Connection is secure (HTTPS)'
                  : 'Connection is not secure (HTTP)'}
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', wordBreak: 'break-all' }}>
              {activeTab.url}
            </div>
            {!urlInfo.isInternal && (
              <div style={{ fontSize: 12, color: 'var(--success)', marginTop: 6 }}>
                Trackers blocked: {activeTab.blockedTrackers || 0} &bull; Sandbox:{' '}
                {settings.strictSandbox ? 'Strict' : 'Standard'}
              </div>
            )}
          </div>
          <div className="menu-divider" />
          {!urlInfo.isInternal && (
            <>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setCurrentTabs((prev) =>
                    prev.map((t) =>
                      t.id === activeTab.id
                        ? { ...t, safeReader: !t.safeReader, reloadNonce: t.reloadNonce + 1 }
                        : t
                    )
                  );
                  setSiteInfoOpen(false);
                }}
              >
                <Shield size={15} />
                <span>Safe Reader (No-JS): {activeTab.safeReader ? 'ON' : 'OFF'}</span>
              </button>
              <a
                className="menu-item"
                style={{ textDecoration: 'none' }}
                href={getDownloadUrl(activeTab.url, activeProfileId)}
                onClick={() => {
                  setSiteInfoOpen(false);
                  setTimeout(() => {
                    browserApi.getDownloads(activeProfileId).then((r) => setDownloads(r.downloads || []));
                  }, 800);
                }}
              >
                <FileDown size={15} />
                <span>Download / Save this page</span>
              </a>
            </>
          )}
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              navigateTab('ml://security');
              setSiteInfoOpen(false);
            }}
          >
            <ShieldCheck size={15} />
            <span>Open Security &amp; Privacy Center</span>
          </button>
        </div>
      )}

      {/* 5. Downloads Popover */}
      {downloadsOpen && (
        <div className="popover-menu" style={{ right: 76, width: 320 }} onClick={(e) => e.stopPropagation()}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px' }}>
            <strong>Recent Downloads</strong>
            <button
              type="button"
              className="pill-btn"
              style={{ padding: '4px 10px', fontSize: 11.5 }}
              onClick={() => {
                navigateTab('ml://downloads');
                setDownloadsOpen(false);
              }}
            >
              Show all
            </button>
          </div>
          <div className="menu-divider" />
          {downloads.length === 0 ? (
            <div style={{ padding: '12px 10px', fontSize: 13, color: 'var(--text-muted)' }}>
              No recent downloads
            </div>
          ) : (
            downloads.slice(0, 4).map((dl) => (
              <a
                key={dl.id}
                href={getDownloadUrl(dl.url, activeProfileId)}
                className="menu-item"
                style={{ textDecoration: 'none' }}
              >
                <FileDown size={15} color="var(--accent)" />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {dl.filename}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{formatBytes(dl.size)}</div>
                </div>
              </a>
            ))
          )}
        </div>
      )}

      {/* 6. 3-Dot Menu */}
      {menuOpen && (
        <div className="popover-menu" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              openNewTab();
              setMenuOpen(false);
            }}
          >
            <Plus size={16} /> New tab <span className="menu-shortcut">Ctrl+T</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setGroupModalState({ tabId: null, initialTab: null, defaultKind: 'whatsapp' });
              setMenuOpen(false);
            }}
          >
            <MessageCircle size={16} color="#188038" /> + Add WhatsApp Login
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setIsIncognito((v) => !v);
              setMenuOpen(false);
            }}
          >
            <VenetianMask size={16} /> {isIncognito ? 'Exit Incognito mode' : 'New Incognito mode'}
          </button>
          <div className="menu-divider" />
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              navigateTab('ml://groups');
              setMenuOpen(false);
            }}
          >
            <Layers size={16} /> Saved Groups
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              navigateTab('ml://history');
              setMenuOpen(false);
            }}
          >
            <History size={16} /> History
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              navigateTab('ml://downloads');
              setMenuOpen(false);
            }}
          >
            <Download size={16} /> Downloads
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              navigateTab('ml://bookmarks');
              setMenuOpen(false);
            }}
          >
            <Bookmark size={16} /> Bookmarks
          </button>
          <div className="menu-divider" />
          <div className="zoom-row">
            <span>Zoom</span>
            <div className="zoom-controls">
              <button
                type="button"
                className="nav-btn"
                onClick={() => handleUpdateSettings({ zoomLevel: Math.max(75, (settings.zoomLevel || 100) - 10) })}
              >
                <ZoomOut size={15} />
              </button>
              <span style={{ minWidth: 42, textAlign: 'center', fontWeight: 500 }}>
                {settings.zoomLevel || 100}%
              </span>
              <button
                type="button"
                className="nav-btn"
                onClick={() => handleUpdateSettings({ zoomLevel: Math.min(150, (settings.zoomLevel || 100) + 10) })}
              >
                <ZoomIn size={15} />
              </button>
            </div>
          </div>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setFindOpen(true);
              setMenuOpen(false);
            }}
          >
            <Search size={16} /> Find in page <span className="menu-shortcut">Ctrl+F</span>
          </button>
          <div className="menu-divider" />
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              navigateTab('ml://security');
              setMenuOpen(false);
            }}
          >
            <ShieldCheck size={16} color="var(--success)" /> Security Center
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              navigateTab('ml://settings');
              setMenuOpen(false);
            }}
          >
            <Settings size={16} /> Settings
          </button>
          <div className="menu-divider" />
          <button
            type="button"
            className="menu-item"
            style={{ color: 'var(--danger)' }}
            onClick={async () => {
              setMenuOpen(false);
              await browserApi.appLogout().catch(() => {});
              saveAppToken('');
              setAppUser(null);
            }}
          >
            <LogOut size={16} /> Sign out ({appUser.username})
          </button>
        </div>
      )}

      {/* 7. Viewport (Single or Split View) */}
      <main className="viewport">
        {activeTab?.loading && (
          <div className="loading-bar">
            <div className="loading-bar-inner" />
          </div>
        )}

        {findOpen && (
          <div className="find-bar">
            <input
              type="text"
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleFind(e.shiftKey);
              }}
              placeholder="Find in page..."
              autoFocus
            />
            <button type="button" className="nav-btn" onClick={() => handleFind(true)} title="Previous">
              <ChevronUp size={16} />
            </button>
            <button type="button" className="nav-btn" onClick={() => handleFind(false)} title="Next">
              <ChevronDown size={16} />
            </button>
            <button type="button" className="nav-btn" onClick={() => setFindOpen(false)} title="Close">
              <X size={15} />
            </button>
          </div>
        )}

        {splitTab ? (
          <div className="split-container">
            <div className="split-pane">
              <div className="split-pane-bar">
                <span>Left: {activeTab?.title}</span>
              </div>
              <div style={{ flex: 1, minHeight: 0 }}>{renderTabViewport(activeTab)}</div>
            </div>
            <div className="split-pane">
              <div className="split-pane-bar">
                <span>Split View: {splitTab.title}</span>
                <button
                  type="button"
                  className="nav-btn"
                  style={{ width: 22, height: 22 }}
                  title="Close split view"
                  onClick={() => setSplitTabId(null)}
                >
                  <X size={13} />
                </button>
              </div>
              <div style={{ flex: 1, minHeight: 0 }}>{renderTabViewport(splitTab)}</div>
            </div>
          </div>
        ) : (
          renderTabViewport(activeTab)
        )}
      </main>

      {/* 8. Multi-Profile Modal */}
      {profilesModalOpen && (
        <ProfileModal
          profiles={profiles}
          activeProfileId={activeProfileId}
          isIncognito={isIncognito}
          onClose={() => setProfilesModalOpen(false)}
          onRefreshProfiles={loadProfilesList}
          onToggleIncognito={() => setIsIncognito((v) => !v)}
          onProfileActivated={async (id) => {
            setIsIncognito(false);
            setActiveProfileId(id);
            setStoredProfileId(id);
            await loadProfileData(id);
          }}
        />
      )}

      {/* 9. Add to New Group Modal */}
      {groupModalState && (
        <GroupModal
          initialTab={groupModalState.initialTab}
          defaultKind={groupModalState.defaultKind}
          onClose={() => setGroupModalState(null)}
          onCreate={handleCreateGroup}
        />
      )}

      {/* 10. Chrome-style Inline Group Editor Bubble */}
      {groupBubble && bubbleGroup && (
        <div
          className="group-bubble-popover"
          style={{ left: groupBubble.x, top: groupBubble.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <input
            type="text"
            className="group-bubble-input"
            value={bubbleGroup.name}
            placeholder="Name this group"
            autoFocus
            onFocus={(e) => e.target.select()}
            onChange={(e) => updateGroupInline(bubbleGroup.id, { name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') setGroupBubble(null);
            }}
          />

          <div className="group-color-row">
            {Object.entries(GROUP_COLORS).map(([colorKey, hex]) => (
              <button
                key={colorKey}
                type="button"
                title={colorKey}
                className={`group-color-dot ${bubbleGroup.color === colorKey ? 'selected' : ''}`}
                style={{ background: hex }}
                onClick={() => updateGroupInline(bubbleGroup.id, { color: colorKey })}
              />
            ))}
          </div>

          <div className="menu-divider" />

          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              const targetUrl =
                bubbleGroup.kind === 'whatsapp' ? 'https://web.whatsapp.com' : 'ml://newtab';
              openNewTab(targetUrl, { groupId: bubbleGroup.id });
              setGroupBubble(null);
            }}
          >
            <Plus size={15} /> New tab in group
          </button>

          <button
            type="button"
            className="context-menu-item"
            onClick={() => ungroupAllTabs(bubbleGroup.id)}
          >
            <Layers size={15} /> Ungroup
          </button>

          <button
            type="button"
            className="context-menu-item"
            onClick={() => closeGroupTabs(bubbleGroup.id)}
          >
            <X size={15} /> Close group from strip
          </button>

          <div className="menu-divider" />

          <button
            type="button"
            className="context-menu-item"
            style={{ color: 'var(--danger)' }}
            onClick={async () => {
              await handleLogoutGroup(bubbleGroup.id);
              setGroupBubble(null);
            }}
          >
            <LogOut size={15} /> Logout &amp; clear session
          </button>
        </div>
      )}
    </div>
  );
}
