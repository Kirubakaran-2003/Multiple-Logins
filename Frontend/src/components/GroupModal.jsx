import React, { useState } from 'react';
import { FolderPlus, MessageCircle, X } from 'lucide-react';
import { GROUP_COLORS } from '../utils/url';

export function GroupModal({ initialTab = null, defaultKind = 'general', onClose, onCreate }) {
  const [name, setName] = useState(
    defaultKind === 'whatsapp' ? 'WhatsApp Account' : initialTab?.title || 'New Group'
  );
  const [color, setColor] = useState(defaultKind === 'whatsapp' ? 'green' : 'blue');
  const [kind, setKind] = useState(defaultKind);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Group name is required.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onCreate({
        name: name.trim(),
        color,
        kind,
        tab:
          kind === 'whatsapp' && !initialTab
            ? {
                title: `WhatsApp (${name.trim()})`,
                url: 'https://web.whatsapp.com',
                favicon: 'https://web.whatsapp.com/favicon.ico',
              }
            : initialTab,
      });
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to create group.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h2 style={{ margin: 0, fontSize: 18, display: 'flex', alignItems: 'center', gap: 8 }}>
            {kind === 'whatsapp' ? <MessageCircle size={19} color="#188038" /> : <FolderPlus size={19} />}
            Add to New Group
          </h2>
          <button type="button" className="nav-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {error && <div className="error-banner">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="modal-field">
            <label>Group Type</label>
            <select
              value={kind}
              onChange={(e) => {
                const next = e.target.value;
                setKind(next);
                if (next === 'whatsapp' && color === 'blue') setColor('green');
              }}
            >
              <option value="general">Tab Group (Isolated Website Cookies)</option>
              <option value="whatsapp">WhatsApp Multi-Login Container (Separate Number)</option>
            </select>
          </div>

          <div className="modal-field">
            <label>Group Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. WhatsApp Number 1, Business WA, Work"
              autoFocus
            />
          </div>

          <div className="modal-field">
            <label>Group Color</label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {Object.entries(GROUP_COLORS).map(([key, hex]) => (
                <button
                  key={key}
                  type="button"
                  title={key}
                  onClick={() => setColor(key)}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: '50%',
                    background: hex,
                    border: color === key ? '3px solid var(--text-primary)' : '2px solid transparent',
                    cursor: 'pointer',
                  }}
                />
              ))}
            </div>
          </div>

          <p style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5, margin: '8px 0 16px' }}>
            {kind === 'whatsapp'
              ? 'Creates a dedicated isolated container for this WhatsApp number. Logging in here will never log out your other WhatsApp groups, and it stays saved until you click Logout.'
              : 'All tabs inside this group share an isolated session & cookie container separate from other groups, and stay saved until you log out or delete the group.'}
          </p>

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <button type="button" className="pill-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="pill-btn primary" disabled={busy}>
              Save &amp; Create Group
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
