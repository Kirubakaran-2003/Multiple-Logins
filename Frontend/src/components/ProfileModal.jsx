import React, { useState } from 'react';
import { Lock, Plus, Trash2, UserCheck, VenetianMask, X } from 'lucide-react';
import { browserApi, saveProfileToken } from '../api';

const AVATAR_COLORS = ['#1a73e8', '#188038', '#d93025', '#9334e6', '#e37400', '#007b83'];

export function ProfileModal({
  profiles,
  activeProfileId,
  isIncognito,
  onClose,
  onProfileActivated,
  onToggleIncognito,
  onRefreshProfiles,
}) {
  const [mode, setMode] = useState('list'); // 'list' | 'create' | 'unlock'
  const [selectedProfile, setSelectedProfile] = useState(null);
  const [password, setPassword] = useState('');
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newColor, setNewColor] = useState(AVATAR_COLORS[0]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSelectProfile = async (profile) => {
    setError('');
    if (profile.hasPassword) {
      setSelectedProfile(profile);
      setPassword('');
      setMode('unlock');
      return;
    }

    setBusy(true);
    try {
      const res = await browserApi.loginProfile(profile.id, '');
      saveProfileToken(profile.id, res.token);
      onProfileActivated(profile.id);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleUnlock = async (e) => {
    e.preventDefault();
    if (!selectedProfile) return;
    setBusy(true);
    setError('');
    try {
      const res = await browserApi.loginProfile(selectedProfile.id, password);
      saveProfileToken(selectedProfile.id, res.token);
      onProfileActivated(selectedProfile.id);
      onClose();
    } catch (err) {
      setError(err.message || 'Incorrect password.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newName.trim()) {
      setError('Profile name is required.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await browserApi.createProfile({
        name: newName.trim(),
        email: newEmail.trim(),
        color: newColor,
        password: newPassword,
      });
      if (res.token) {
        saveProfileToken(res.profile.id, res.token);
      }
      await onRefreshProfiles();
      onProfileActivated(res.profile.id);
      onClose();
    } catch (err) {
      setError(err.message || 'Could not create profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (e, id) => {
    e.stopPropagation();
    setError('');
    try {
      await browserApi.deleteProfile(id);
      await onRefreshProfiles();
      if (activeProfileId === id) {
        onProfileActivated('default');
      }
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>
            {mode === 'create'
              ? 'Create Browser Profile'
              : mode === 'unlock'
              ? `Unlock ${selectedProfile?.name}`
              : 'Profiles & Multiple Logins'}
          </h2>
          <button type="button" className="nav-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {error && <div className="error-banner">{error}</div>}

        {mode === 'list' && (
          <>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--text-secondary)' }}>
              Each profile keeps isolated bookmarks, history, downloads, and security settings.
            </p>

            <div style={{ maxHeight: 260, overflowY: 'auto', marginBottom: 14 }}>
              {profiles.map((p) => {
                const isActive = p.id === activeProfileId && !isIncognito;
                return (
                  <div
                    key={p.id}
                    className="list-row"
                    style={{
                      cursor: 'pointer',
                      borderColor: isActive ? 'var(--accent)' : undefined,
                    }}
                    onClick={() => handleSelectProfile(p)}
                  >
                    <span className="profile-avatar" style={{ background: p.color, width: 32, height: 32, fontSize: 14 }}>
                      {p.avatarLetter}
                    </span>
                    <div className="list-row-main">
                      <div className="list-row-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {p.name}
                        {p.hasPassword && <Lock size={12} color="var(--text-muted)" />}
                      </div>
                      <div className="list-row-sub">{p.email}</div>
                    </div>
                    {isActive && <UserCheck size={16} color="var(--accent)" />}
                    {p.id !== 'default' && (
                      <button
                        type="button"
                        className="nav-btn"
                        title="Delete profile"
                        onClick={(e) => handleDelete(e, p.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="pill-btn primary"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() => {
                  setError('');
                  setMode('create');
                }}
              >
                <Plus size={15} /> Add Profile / Login
              </button>
              <button
                type="button"
                className="pill-btn"
                onClick={() => {
                  onToggleIncognito();
                  onClose();
                }}
              >
                <VenetianMask size={15} /> {isIncognito ? 'Exit Incognito' : 'Incognito Mode'}
              </button>
            </div>
          </>
        )}

        {mode === 'unlock' && (
          <form onSubmit={handleUnlock}>
            <div className="modal-field">
              <label>Enter password for {selectedProfile?.name}</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Profile password"
                autoFocus
              />
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" className="pill-btn" onClick={() => setMode('list')}>
                Back
              </button>
              <button type="submit" className="pill-btn primary" disabled={busy}>
                Unlock &amp; Switch
              </button>
            </div>
          </form>
        )}

        {mode === 'create' && (
          <form onSubmit={handleCreate}>
            <div className="modal-field">
              <label>Profile Name</label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Study, Office, Shopping"
                autoFocus
              />
            </div>
            <div className="modal-field">
              <label>Account Email (optional)</label>
              <input
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="name@example.com"
              />
            </div>
            <div className="modal-field">
              <label>Lock Password (optional, recommended for shared devices)</label>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Leave blank for instant switching"
              />
            </div>
            <div className="modal-field">
              <label>Profile Color</label>
              <div style={{ display: 'flex', gap: 8 }}>
                {AVATAR_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setNewColor(c)}
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: '50%',
                      background: c,
                      border: newColor === c ? '3px solid var(--text-primary)' : '2px solid transparent',
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
              <button type="button" className="pill-btn" onClick={() => setMode('list')}>
                Cancel
              </button>
              <button type="submit" className="pill-btn primary" disabled={busy}>
                Create Profile
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
