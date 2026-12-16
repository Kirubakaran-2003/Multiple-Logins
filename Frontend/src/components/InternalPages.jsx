import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Bookmark,
  Calculator,
  CheckCircle2,
  CloudSun,
  Download,
  ExternalLink,
  FolderPlus,
  Globe,
  History,
  Image,
  Layers,
  Lock,
  LogOut,
  MessageCircle,
  Newspaper,
  Play,
  Plus,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Trash2,
  VenetianMask,
  X,
} from 'lucide-react';
import { browserApi, getDownloadUrl } from '../api';
import { formatBytes, formatRelativeTime, getSearchQueryFromUrl, GROUP_COLORS } from '../utils/url';

export function NewTabPage({
  bookmarks,
  profileId,
  isIncognito,
  onNavigate,
}) {
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q || q.startsWith('http') || !focused) {
      setSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      browserApi
        .suggest(q, profileId)
        .then((res) => setSuggestions(res.suggestions || []))
        .catch(() => setSuggestions([]));
    }, 150);
    return () => clearTimeout(timer);
  }, [query, focused, profileId]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!query.trim()) return;
    setFocused(false);
    onNavigate(query.trim());
  };

  return (
    <div className="internal-page">
      <div className="newtab-page">
        {isIncognito ? (
          <>
            <VenetianMask size={58} strokeWidth={1.6} style={{ marginBottom: 14, color: '#a8c7fa' }} />
            <h1 style={{ margin: '0 0 8px', fontSize: 28 }}>Private Session (Incognito)</h1>
            <p
              style={{
                maxWidth: 500,
                textAlign: 'center',
                color: 'var(--text-secondary)',
                fontSize: 14,
                lineHeight: 1.6,
                marginBottom: 24,
              }}
            >
              Tabs opened here won&apos;t be saved to your profile history or persistent groups after
              closing Incognito mode.
            </p>
          </>
        ) : (
          <>
            <img src="/logo.jpg" alt="Multiple Logins" className="newtab-brand-logo" />
            <div className="brand-title" style={{ marginBottom: 22, fontSize: 38 }}>
              Multiple Logins
            </div>
          </>
        )}

        <div className="newtab-search-wrap">
          <form className="newtab-search-form" onSubmit={handleSubmit}>
            <Search size={18} color="var(--text-muted)" />
            <input
              type="text"
              value={query}
              onFocus={() => setFocused(true)}
              onBlur={() => setTimeout(() => setFocused(false), 150)}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search the web or type a URL"
              autoFocus
            />
            {query && (
              <button type="submit" className="pill-btn primary" style={{ height: 32 }}>
                Search
              </button>
            )}
          </form>

          {focused && suggestions.length > 0 && (
            <div className="omnibox-suggestions" style={{ top: 52 }}>
              {suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="suggestion-row"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setFocused(false);
                    onNavigate(s);
                  }}
                >
                  <Search size={14} color="var(--text-muted)" />
                  <span>{s}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="shortcuts-grid">
          {(bookmarks || []).slice(0, 8).map((bm) => (
            <button
              key={bm.id}
              type="button"
              className="shortcut-tile"
              onClick={() => onNavigate(bm.url)}
              title={bm.url}
            >
              <div className="shortcut-icon-circle">
                {bm.favicon ? (
                  <img
                    src={bm.favicon}
                    alt=""
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                ) : (
                  <Globe size={20} />
                )}
              </div>
              <span className="shortcut-label">{bm.title}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function WhatsAppContainerView({
  group,
  profileId,
  url,
  onLaunchContainer,
  onAddNewWhatsAppGroup,
  onLogoutGroup,
}) {
  const [statusMsg, setStatusMsg] = useState('Opening WhatsApp Web...');
  const [busy, setBusy] = useState(false);

  const launchNow = async () => {
    setBusy(true);
    try {
      if (group?.id) {
        await onLaunchContainer(group.id, url);
        setStatusMsg(`WhatsApp Web is open in isolated Group "${group.name}". Your session stays logged in until you click Logout.`);
      } else {
        await browserApi.launchContainer(url, `profile-${profileId}`, profileId);
        setStatusMsg('WhatsApp Web is open! To use another WhatsApp number without logging out this one, right-click the tab and choose "Add tab to new group".');
      }
    } catch (err) {
      setStatusMsg(err.message || 'Could not open WhatsApp Web window.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    launchNow();
    // Auto-launch once when entering WhatsApp Web for this tab/group
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group?.id, url]);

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
            <h2 style={{ margin: 0, fontSize: 20 }}>
              {group ? `WhatsApp Web — ${group.name}` : 'WhatsApp Web'}
            </h2>
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              {group
                ? 'Isolated Group Session — stays logged in until you click Logout'
                : 'Default Profile Session'}
            </div>
          </div>
        </div>

        <div className="card" style={{ borderColor: 'var(--accent)', fontSize: 13.5, lineHeight: 1.55 }}>
          {statusMsg}
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="pill-btn primary" disabled={busy} onClick={launchNow}>
            <Play size={15} /> {busy ? 'Opening...' : 'Focus / Reopen WhatsApp'}
          </button>
          <button type="button" className="pill-btn" onClick={onAddNewWhatsAppGroup}>
            <Plus size={15} /> Add Another WhatsApp Account
          </button>
          {group && (
            <button
              type="button"
              className="pill-btn danger"
              onClick={async () => {
                await onLogoutGroup(group.id);
                setStatusMsg('Logged out and cleared this WhatsApp session.');
              }}
            >
              <LogOut size={15} /> Logout
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function GroupsPage({
  groups,
  onCreateGroupClick,
  onCreateWhatsAppClick,
  onOpenGroupTabs,
  onLaunchGroupContainer,
  onLogoutGroup,
  onDeleteGroup,
  onAddTabToGroup,
}) {
  const [tabInputs, setTabInputs] = useState({});
  const [notice, setNotice] = useState('');

  return (
    <div className="internal-page">
      <div className="page-container">
        <div className="page-header">
          <h1>
            <Layers size={22} /> Saved Groups &amp; Persistent Logins
          </h1>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="pill-btn primary" onClick={onCreateWhatsAppClick}>
              <MessageCircle size={15} /> + Add WhatsApp Login
            </button>
            <button type="button" className="pill-btn" onClick={onCreateGroupClick}>
              <FolderPlus size={15} /> + New Group
            </button>
          </div>
        </div>

        {notice && (
          <div className="card" style={{ borderColor: 'var(--accent)', fontSize: 13.5 }}>
            {notice}
          </div>
        )}

        {(!groups || groups.length === 0) ? (
          <div className="card">
            No groups created yet. Right-click any tab and select{' '}
            <strong>Add tab to new group</strong>, or click <strong>+ Add WhatsApp Login</strong>{' '}
            above to create your first persistent group!
          </div>
        ) : (
          groups.map((g) => {
            const hex = GROUP_COLORS[g.color] || '#1a73e8';
            const isActiveSession =
              g.loggedIn || g.container?.hasBrowserProfile || g.container?.hasProxyCookies;
            const inputVal = tabInputs[g.id] || '';

            return (
              <div key={g.id} className="card" style={{ borderLeft: `5px solid ${hex}` }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                    marginBottom: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span
                      style={{
                        width: 14,
                        height: 14,
                        borderRadius: '50%',
                        background: hex,
                      }}
                    />
                    <strong style={{ fontSize: 17 }}>{g.name}</strong>
                    <span className={`status-pill ${isActiveSession ? 'active' : 'idle'}`}>
                      {isActiveSession ? 'Logged In (Persistent)' : 'Ready'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="pill-btn primary"
                      onClick={() => onOpenGroupTabs(g)}
                    >
                      <ExternalLink size={14} /> Open in Tab Strip
                    </button>
                    <button
                      type="button"
                      className="pill-btn danger"
                      onClick={async () => {
                        await onLogoutGroup(g.id);
                        setNotice(`Logged out "${g.name}" and cleared its session cookies/profile.`);
                      }}
                    >
                      <LogOut size={14} /> Logout
                    </button>
                    <button
                      type="button"
                      className="nav-btn"
                      title="Delete group"
                      onClick={() => onDeleteGroup(g.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>

                <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 10 }}>
                  Saved tabs ({g.tabs?.length || 0}) &bull; Proxy cookies: {g.container?.cookieCount || 0} &bull;{' '}
                  {g.container?.hasBrowserProfile ? 'Isolated App Profile Active' : 'Container Ready'}
                </div>

                {(g.tabs || []).map((t) => (
                  <div key={t.id} className="list-row" style={{ marginBottom: 6 }}>
                    <Globe size={15} color={hex} />
                    <div className="list-row-main" onClick={() => onOpenGroupTabs(g, t.url)}>
                      <div className="list-row-title">{t.title}</div>
                      <div className="list-row-sub">{t.url}</div>
                    </div>
                  </div>
                ))}

                <form
                  style={{ display: 'flex', gap: 8, marginTop: 10 }}
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!inputVal.trim()) return;
                    const normalized = inputVal.trim().startsWith('http')
                      ? inputVal.trim()
                      : `https://${inputVal.trim()}`;
                    await onAddTabToGroup(g.id, { title: normalized, url: normalized });
                    setTabInputs((prev) => ({ ...prev, [g.id]: '' }));
                  }}
                >
                  <input
                    type="text"
                    className="search-input-inline"
                    style={{ flex: 1, height: 34 }}
                    placeholder="Add website URL to this group (e.g. https://web.whatsapp.com)"
                    value={inputVal}
                    onChange={(e) => setTabInputs((prev) => ({ ...prev, [g.id]: e.target.value }))}
                  />
                  <button type="submit" className="pill-btn">
                    <Plus size={14} /> Add to Group
                  </button>
                </form>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export function SearchResultsPage({ url, profileId, searchEngine, onNavigate, onNewTab }) {
  const initialQuery = getSearchQueryFromUrl(url);
  const [queryInput, setQueryInput] = useState(initialQuery);
  const [searchType, setSearchType] = useState('all'); // 'all' | 'images' | 'news'
  const [page, setPage] = useState(1);
  const [data, setData] = useState({
    query: initialQuery,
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
  });
  const [selectedImage, setSelectedImage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setQueryInput(initialQuery);
    setPage(1);
    setSearchType('all');
    setSelectedImage(null);
  }, [initialQuery]);

  useEffect(() => {
    if (!initialQuery) return;
    let cancelled = false;
    setLoading(true);
    setError('');

    browserApi
      .search(initialQuery, searchEngine, { type: searchType, page }, profileId)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Search failed.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [initialQuery, profileId, searchEngine, searchType, page]);

  const handleSearch = (e) => {
    e.preventDefault();
    if (!queryInput.trim()) return;
    onNavigate(queryInput.trim());
  };

  return (
    <div className="internal-page">
      <div className="page-container" style={{ maxWidth: 1020 }}>
        <form className="newtab-search-form" style={{ maxWidth: 680, marginBottom: 14 }} onSubmit={handleSearch}>
          <Search size={18} color="var(--text-muted)" />
          <input
            type="text"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            placeholder="Search the web..."
          />
          <button type="submit" className="pill-btn primary" style={{ height: 32 }}>
            Search
          </button>
        </form>

        <div className="search-tabs">
          <button
            type="button"
            className={`search-tab-btn ${searchType === 'all' ? 'active' : ''}`}
            onClick={() => {
              setSearchType('all');
              setPage(1);
            }}
          >
            <Search size={14} /> All
          </button>
          <button
            type="button"
            className={`search-tab-btn ${searchType === 'images' ? 'active' : ''}`}
            onClick={() => {
              setSearchType('images');
              setPage(1);
            }}
          >
            <Image size={14} /> Images
          </button>
          <button
            type="button"
            className={`search-tab-btn ${searchType === 'news' ? 'active' : ''}`}
            onClick={() => {
              setSearchType('news');
              setPage(1);
            }}
          >
            <Newspaper size={14} /> News
          </button>
        </div>

        {loading && (
          <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="tab-spinner" />
            <span>Searching for &ldquo;{initialQuery}&rdquo;...</span>
          </div>
        )}

        {error && <div className="error-banner">{error}</div>}

        {/* ALL TAB */}
        {!loading && searchType === 'all' && (
          <div className={data.knowledgePanel ? 'search-layout' : ''}>
            <div>
              {data.calculator && (
                <div className="card" style={{ borderLeft: '4px solid var(--accent)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
                    <Calculator size={14} /> Calculator
                  </div>
                  <div style={{ fontSize: 14, color: 'var(--text-secondary)' }}>
                    {data.calculator.expression} =
                  </div>
                  <div style={{ fontSize: 30, fontWeight: 700 }}>{data.calculator.result}</div>
                </div>
              )}

              {data.weather && (
                <div className="card" style={{ borderLeft: '4px solid #f29900' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--text-muted)' }}>
                        <CloudSun size={15} color="#f29900" /> Weather &bull; {data.weather.location}
                      </div>
                      <div style={{ fontSize: 32, fontWeight: 700, margin: '4px 0' }}>
                        {data.weather.tempC}&deg;C{' '}
                        <span style={{ fontSize: 15, fontWeight: 500, color: 'var(--text-muted)' }}>
                          ({data.weather.tempF}&deg;F)
                        </span>
                      </div>
                      <div style={{ fontSize: 14 }}>{data.weather.condition}</div>
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.7 }}>
                      <div>Feels like: {data.weather.feelsLikeC}&deg;C</div>
                      <div>Humidity: {data.weather.humidity}%</div>
                      <div>Wind: {data.weather.windKmph} km/h</div>
                    </div>
                  </div>
                </div>
              )}

              {data.dictionary && (
                <div className="card" style={{ borderLeft: '4px solid #188038' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
                    <BookOpen size={14} /> Dictionary
                  </div>
                  <div style={{ fontSize: 20, fontWeight: 700 }}>
                    {data.dictionary.word}{' '}
                    <span style={{ fontSize: 13.5, fontWeight: 400, color: 'var(--text-muted)' }}>
                      {data.dictionary.phonetic} &bull; {data.dictionary.partOfSpeech}
                    </span>
                  </div>
                  <p style={{ margin: '6px 0 4px', fontSize: 14, lineHeight: 1.5 }}>
                    {data.dictionary.definition}
                  </p>
                  {data.dictionary.example && (
                    <div style={{ fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic' }}>
                      &ldquo;{data.dictionary.example}&rdquo;
                    </div>
                  )}
                </div>
              )}

              {data.instantAnswer && !data.knowledgePanel && (
                <div className="card" style={{ borderLeft: '4px solid var(--accent)' }}>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
                    Instant Answer &bull; {data.instantAnswer.source}
                  </div>
                  <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>{data.instantAnswer.heading}</h2>
                  <p style={{ margin: '0 0 10px', fontSize: 14, lineHeight: 1.6, color: 'var(--text-secondary)' }}>
                    {data.instantAnswer.text}
                  </p>
                  {data.instantAnswer.url && (
                    <button
                      type="button"
                      className="pill-btn"
                      onClick={() => onNavigate(data.instantAnswer.url)}
                    >
                      Open source <ExternalLink size={13} />
                    </button>
                  )}
                </div>
              )}

              {data.previewImages?.length > 0 && (
                <div className="card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <strong style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
                      <Image size={15} /> Images for {initialQuery}
                    </strong>
                    <button
                      type="button"
                      className="pill-btn"
                      onClick={() => setSearchType('images')}
                    >
                      View all images
                    </button>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 8 }}>
                    {data.previewImages.map((im, idx) => (
                      <button
                        key={`${im.img}-${idx}`}
                        type="button"
                        className="image-tile"
                        onClick={() => setSelectedImage(im)}
                        title={im.title}
                      >
                        <img
                          src={im.thumb || im.img}
                          alt={im.title}
                          style={{ height: 96 }}
                          onError={(e) => {
                            e.currentTarget.style.display = 'none';
                          }}
                        />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(data.results || []).length === 0 && !error && (
                <div className="card">
                  No results found for &ldquo;{initialQuery}&rdquo;. Try another search term or direct domain.
                </div>
              )}

              {(data.results || []).map((item) => (
                <div key={item.url} className="search-result-card">
                  <div className="result-url-row">
                    {item.favicon ? (
                      <img
                        src={item.favicon}
                        alt=""
                        style={{ width: 14, height: 14, borderRadius: 2 }}
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                        }}
                      />
                    ) : (
                      <Globe size={13} />
                    )}
                    <span>{item.displayUrl}</span>
                    <button
                      type="button"
                      className="pill-btn"
                      style={{ marginLeft: 'auto', padding: '2px 8px', fontSize: 11 }}
                      onClick={() => onNewTab(item.url)}
                    >
                      New tab
                    </button>
                  </div>
                  <button
                    type="button"
                    className="result-title-btn"
                    onClick={() => onNavigate(item.url)}
                  >
                    {item.title}
                  </button>
                  <p className="result-snippet">{item.snippet}</p>
                </div>
              ))}

              {data.relatedSearches?.length > 0 && (
                <div className="card">
                  <strong style={{ fontSize: 13.5 }}>Related searches</strong>
                  <div className="related-chips">
                    {data.relatedSearches.map((term) => (
                      <button
                        key={term}
                        type="button"
                        className="pill-btn"
                        onClick={() => onNavigate(term)}
                      >
                        <Search size={12} /> {term}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(data.results || []).length > 0 && (
                <div className="pagination-bar">
                  <button
                    type="button"
                    className="pill-btn"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    Previous
                  </button>
                  {[1, 2, 3, 4].map((pNum) => (
                    <button
                      key={pNum}
                      type="button"
                      className={`pill-btn ${page === pNum ? 'primary' : ''}`}
                      onClick={() => setPage(pNum)}
                    >
                      {pNum}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
            </div>

            {data.knowledgePanel && (
              <aside className="knowledge-panel">
                {data.knowledgePanel.thumbnail && (
                  <img src={data.knowledgePanel.thumbnail} alt={data.knowledgePanel.title} />
                )}
                <h2 style={{ margin: '0 0 4px', fontSize: 20 }}>{data.knowledgePanel.title}</h2>
                {data.knowledgePanel.description && (
                  <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 10 }}>
                    {data.knowledgePanel.description}
                  </div>
                )}
                <p style={{ margin: '0 0 12px', fontSize: 13.5, lineHeight: 1.55, color: 'var(--text-secondary)' }}>
                  {data.knowledgePanel.extract}
                </p>
                <button
                  type="button"
                  className="pill-btn primary"
                  onClick={() => onNavigate(data.knowledgePanel.url)}
                >
                  Read on Wikipedia <ExternalLink size={13} />
                </button>
              </aside>
            )}
          </div>
        )}

        {/* IMAGES TAB */}
        {!loading && searchType === 'images' && (
          <div className="images-grid">
            {(data.images || []).length === 0 ? (
              <div className="card">No images found for &ldquo;{initialQuery}&rdquo;.</div>
            ) : (
              data.images.map((im, idx) => (
                <button
                  key={`${im.img}-${idx}`}
                  type="button"
                  className="image-tile"
                  onClick={() => setSelectedImage(im)}
                  title={im.title}
                >
                  <img
                    src={im.thumb || im.img}
                    alt={im.title}
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                  />
                  <div className="image-tile-caption">{im.title}</div>
                </button>
              ))
            )}
          </div>
        )}

        {/* IMAGE LIGHTBOX PREVIEW */}
        {selectedImage && (
          <div className="modal-backdrop" onClick={() => setSelectedImage(null)}>
            <div
              className="modal-card"
              style={{ maxWidth: 680, padding: 18 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                <strong style={{ fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', paddingRight: 12 }}>
                  {selectedImage.title}
                </strong>
                <button type="button" className="nav-btn" onClick={() => setSelectedImage(null)}>
                  <X size={18} />
                </button>
              </div>
              <div style={{ textAlign: 'center', background: 'var(--bg-surface)', borderRadius: 12, padding: 10, marginBottom: 14 }}>
                <img
                  src={selectedImage.img}
                  alt={selectedImage.title}
                  style={{ maxWidth: '100%', maxHeight: '55vh', borderRadius: 8, objectFit: 'contain' }}
                  onError={(e) => {
                    if (selectedImage.thumb && e.currentTarget.src !== selectedImage.thumb) {
                      e.currentTarget.src = selectedImage.thumb;
                    }
                  }}
                />
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {selectedImage.page && (
                  <button
                    type="button"
                    className="pill-btn primary"
                    onClick={() => {
                      const target = selectedImage.page;
                      setSelectedImage(null);
                      onNavigate(target);
                    }}
                  >
                    <ExternalLink size={14} /> Visit Website
                  </button>
                )}
                <a
                  className="pill-btn"
                  style={{ textDecoration: 'none' }}
                  href={getDownloadUrl(selectedImage.img, profileId)}
                >
                  <Download size={14} /> Download Image
                </a>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => onNewTab(selectedImage.img)}
                >
                  Open Image in New Tab
                </button>
              </div>
            </div>
          </div>
        )}

        {/* NEWS TAB */}
        {!loading && searchType === 'news' && (
          <div>
            {(data.news || []).length === 0 ? (
              <div className="card">No news articles found for &ldquo;{initialQuery}&rdquo;.</div>
            ) : (
              data.news.map((n) => (
                <div key={n.url} className="search-result-card">
                  <div className="result-url-row">
                    <Newspaper size={13} />
                    <span>{n.source || n.url}</span>
                  </div>
                  <button
                    type="button"
                    className="result-title-btn"
                    onClick={() => onNavigate(n.url)}
                  >
                    {n.title}
                  </button>
                  <p className="result-snippet">{n.snippet}</p>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function HistoryPage({ history, onNavigate, onDeleteItem, onClearAll }) {
  const [filter, setFilter] = useState('');
  const filtered = (history || []).filter(
    (h) =>
      h.title.toLowerCase().includes(filter.toLowerCase()) ||
      h.url.toLowerCase().includes(filter.toLowerCase())
  );

  return (
    <div className="internal-page">
      <div className="page-container">
        <div className="page-header">
          <h1>
            <History size={22} /> History
          </h1>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <input
              type="search"
              className="search-input-inline"
              placeholder="Search history..."
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <button type="button" className="pill-btn danger" onClick={onClearAll}>
              <Trash2 size={14} /> Clear browsing data
            </button>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="card">No browsing history recorded yet.</div>
        ) : (
          filtered.map((item) => (
            <div key={item.id} className="list-row">
              {item.isHttps ? (
                <Lock size={15} color="var(--success)" />
              ) : (
                <Globe size={15} color="var(--text-muted)" />
              )}
              <div className="list-row-main" onClick={() => onNavigate(item.url)}>
                <div className="list-row-title">{item.title}</div>
                <div className="list-row-sub">{item.url}</div>
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {formatRelativeTime(item.visitedAt)}
              </span>
              <button
                type="button"
                className="nav-btn"
                title="Remove"
                onClick={() => onDeleteItem(item.id)}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function BookmarksPage({ bookmarks, onNavigate, onAddBookmark, onDeleteBookmark }) {
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [filter, setFilter] = useState('');

  const handleAdd = (e) => {
    e.preventDefault();
    if (!url.trim()) return;
    const normalized = url.trim().startsWith('http') ? url.trim() : `https://${url.trim()}`;
    onAddBookmark({ title: title.trim() || normalized, url: normalized });
    setTitle('');
    setUrl('');
  };

  const filtered = (bookmarks || []).filter(
    (b) =>
      b.title.toLowerCase().includes(filter.toLowerCase()) ||
      b.url.toLowerCase().includes(filter.toLowerCase())
  );

  return (
    <div className="internal-page">
      <div className="page-container">
        <div className="page-header">
          <h1>
            <Bookmark size={22} /> Bookmarks
          </h1>
          <input
            type="search"
            className="search-input-inline"
            placeholder="Filter bookmarks..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>

        <form className="card" onSubmit={handleAdd} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input
            type="text"
            className="search-input-inline"
            style={{ flex: '1 1 160px' }}
            placeholder="Bookmark title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <input
            type="text"
            className="search-input-inline"
            style={{ flex: '2 1 220px' }}
            placeholder="https://example.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button type="submit" className="pill-btn primary">
            <Plus size={15} /> Add Bookmark
          </button>
        </form>

        {filtered.map((bm) => (
          <div key={bm.id} className="list-row">
            <Globe size={16} color="var(--accent)" />
            <div className="list-row-main" onClick={() => onNavigate(bm.url)}>
              <div className="list-row-title">{bm.title}</div>
              <div className="list-row-sub">{bm.url}</div>
            </div>
            <button
              type="button"
              className="nav-btn"
              title="Delete bookmark"
              onClick={() => onDeleteBookmark(bm.id)}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

export function DownloadsPage({ downloads, profileId, onClearDownloads, onRefreshDownloads }) {
  const [urlInput, setUrlInput] = useState('');

  const triggerDownload = (e) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    const normalized = urlInput.trim().startsWith('http')
      ? urlInput.trim()
      : `https://${urlInput.trim()}`;
    window.open(getDownloadUrl(normalized, profileId), '_blank');
    setUrlInput('');
    setTimeout(onRefreshDownloads, 900);
  };

  return (
    <div className="internal-page">
      <div className="page-container">
        <div className="page-header">
          <h1>
            <Download size={22} /> Downloads
          </h1>
          <button type="button" className="pill-btn danger" onClick={onClearDownloads}>
            <Trash2 size={14} /> Clear all
          </button>
        </div>

        <form className="card" onSubmit={triggerDownload} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input
            type="text"
            className="search-input-inline"
            style={{ flex: 1 }}
            placeholder="Enter a safe URL to download/save (e.g. https://example.com)"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
          />
          <button type="submit" className="pill-btn primary">
            <Download size={14} /> Download Safely
          </button>
        </form>

        {downloads.length === 0 ? (
          <div className="card">No downloads yet in this profile.</div>
        ) : (
          downloads.map((dl) => (
            <div key={dl.id} className="list-row">
              <CheckCircle2 size={18} color="var(--success)" />
              <div className="list-row-main">
                <div className="list-row-title">{dl.filename}</div>
                <div className="list-row-sub">
                  {formatBytes(dl.size)} &bull; {dl.mimeType} &bull; {dl.url}
                </div>
              </div>
              <a
                className="pill-btn"
                href={getDownloadUrl(dl.url, profileId)}
                style={{ textDecoration: 'none' }}
              >
                Save again
              </a>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function SettingsPage({ settings, onUpdateSettings, onOpenProfiles }) {
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [pwMsg, setPwMsg] = useState('');
  const [pwErr, setPwErr] = useState('');

  const handlePasswordChange = async (e) => {
    e.preventDefault();
    setPwMsg('');
    setPwErr('');
    try {
      await browserApi.changeAppPassword(curPw, newPw);
      setCurPw('');
      setNewPw('');
      setPwMsg('Login password updated successfully.');
    } catch (err) {
      setPwErr(err.message || 'Could not update password.');
    }
  };

  return (
    <div className="internal-page">
      <div className="page-container">
        <div className="page-header">
          <h1>
            <Settings size={22} /> Settings
          </h1>
          <button type="button" className="pill-btn primary" onClick={onOpenProfiles}>
            Manage Profiles &amp; Logins
          </button>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Appearance &amp; Search</h3>
          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 500 }}>Theme</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                Customize tab strip and toolbar colors
              </div>
            </div>
            <select
              value={settings.theme}
              onChange={(e) => onUpdateSettings({ theme: e.target.value })}
              className="search-input-inline"
              style={{ minWidth: 150 }}
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="ocean">Ocean Blue</option>
              <option value="rose">Rose Quartz</option>
            </select>
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 500 }}>Show Bookmarks Bar</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                Quickly access favorite websites below the address bar (Ctrl+Shift+B)
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings.showBookmarksBar)}
              onChange={(e) => onUpdateSettings({ showBookmarksBar: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 500 }}>Default Page Zoom</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                Current zoom: {settings.zoomLevel || 100}%
              </div>
            </div>
            <select
              value={settings.zoomLevel || 100}
              onChange={(e) => onUpdateSettings({ zoomLevel: Number(e.target.value) })}
              className="search-input-inline"
              style={{ minWidth: 120 }}
            >
              {[75, 90, 100, 110, 125, 150].map((z) => (
                <option key={z} value={z}>
                  {z}%
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Privacy &amp; Security</h3>
          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 500 }}>Safe Browsing &amp; SSRF Guard</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                Blocks private network IPs, dangerous protocols, and unsafe hosts
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings.safeBrowsing)}
              onChange={(e) => onUpdateSettings({ safeBrowsing: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 500 }}>Block Analytics &amp; Ad Trackers</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                Strips known tracking scripts from proxied web pages
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings.blockTrackers)}
              onChange={(e) => onUpdateSettings({ blockTrackers: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 500 }}>HTTPS-Only Mode</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                Automatically upgrade HTTP connections to encrypted HTTPS
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings.httpsOnly)}
              onChange={(e) => onUpdateSettings({ httpsOnly: e.target.checked })}
            />
          </div>

          <div className="setting-row">
            <div>
              <div style={{ fontWeight: 500 }}>Strict Iframe Origin Sandbox</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                Isolates third-party web pages from your Multiple Logins profile storage
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings.strictSandbox)}
              onChange={(e) => onUpdateSettings({ strictSandbox: e.target.checked })}
            />
          </div>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Change Browser Login Password</h3>
          {pwErr && <div className="error-banner">{pwErr}</div>}
          {pwMsg && (
            <div style={{ marginBottom: 10, fontSize: 13, color: 'var(--success)' }}>{pwMsg}</div>
          )}
          <form onSubmit={handlePasswordChange} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <input
              type="password"
              className="search-input-inline"
              style={{ flex: '1 1 180px' }}
              placeholder="Current password"
              value={curPw}
              onChange={(e) => setCurPw(e.target.value)}
            />
            <input
              type="password"
              className="search-input-inline"
              style={{ flex: '1 1 180px' }}
              placeholder="New password (min 6 chars)"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
            />
            <button type="submit" className="pill-btn primary">
              Update Password
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export function SecurityPage({ settings, profileId, onDataCleared }) {
  const [clearHistory, setClearHistory] = useState(true);
  const [clearDownloads, setClearDownloads] = useState(false);
  const [clearMsg, setClearMsg] = useState('');

  const checks = [
    {
      title: 'Isolated Group Sessions & Multi-Login Containers',
      status: 'Active',
      desc: 'Each Group maintains its own separate cookie jar and isolated browser storage directory so logging into multiple WhatsApp or web accounts never logs out your other sessions.',
    },
    {
      title: 'SSRF, Port & Private Network Protection',
      status: settings.safeBrowsing ? 'Active' : 'Disabled',
      desc: 'DNS-validated outbound proxy blocks localhost, 127.0.0.1, LAN RFC1918, cloud metadata IPs, and non-web ports (SSH/DB/Redis) across all redirects.',
    },
    {
      title: 'Dangerous File & Malware Download Guard',
      status: settings.safeBrowsing ? 'Blocking Executables' : 'Off',
      desc: 'Automatically blocks dangerous executable downloads (.exe, .bat, .ps1, .msi, .vbs, .scr) and sanitizes filenames against path traversal.',
    },
    {
      title: 'Origin-Isolated Tab Sandboxing & Permissions Policy',
      status: settings.strictSandbox ? 'Strict Isolation' : 'Standard Sandbox',
      desc: 'External pages run inside a sandboxed viewport without access to your Multiple Logins profile tokens, camera, mic, or localStorage.',
    },
    {
      title: 'Encrypted Multi-Profile Authentication',
      status: 'scrypt + HMAC-SHA256',
      desc: 'Locked profiles hash passwords with salted scrypt and authenticate requests using signed session tokens.',
    },
  ];

  return (
    <div className="internal-page">
      <div className="page-container">
        <div className="page-header">
          <h1>
            <Shield size={22} color="var(--success)" /> Security &amp; Privacy Center
          </h1>
        </div>

        {checks.map((item) => (
          <div key={item.title} className="card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <strong>{item.title}</strong>
              <span className="pill-btn" style={{ color: 'var(--success)', borderColor: 'var(--success)' }}>
                <ShieldCheck size={14} /> {item.status}
              </span>
            </div>
            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
              {item.desc}
            </p>
          </div>
        ))}

        <div className="card">
          <h3 style={{ marginTop: 0 }}>Clear Browsing Data</h3>
          <div className="setting-row">
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={clearHistory}
                onChange={(e) => setClearHistory(e.target.checked)}
              />
              <span>Browsing history</span>
            </label>
          </div>
          <div className="setting-row">
            <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={clearDownloads}
                onChange={(e) => setClearDownloads(e.target.checked)}
              />
              <span>Download history</span>
            </label>
          </div>
          {clearMsg && (
            <div style={{ marginTop: 10, fontSize: 13, color: 'var(--success)' }}>{clearMsg}</div>
          )}
          <div style={{ marginTop: 14 }}>
            <button
              type="button"
              className="pill-btn danger"
              onClick={async () => {
                await browserApi.clearBrowsingData(
                  { history: clearHistory, downloads: clearDownloads },
                  profileId
                );
                onDataCleared?.({ history: clearHistory, downloads: clearDownloads });
                setClearMsg('Selected browsing data cleared safely.');
              }}
            >
              <Trash2 size={14} /> Clear Data Now
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
