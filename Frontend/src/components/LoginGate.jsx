import React, { useState } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck, User } from 'lucide-react';
import { browserApi, saveAppToken } from '../api';

export function SplashScreen() {
  return (
    <div className="splash-screen">
      <div className="splash-card">
        <div className="splash-logo-ring">
          <img src="/logo.jpg" alt="Multiple Logins" className="splash-logo-img" />
        </div>
        <div className="splash-title">Multiple Logins</div>
        <div className="splash-sub">Secured Multi-Session Browser</div>
        <div className="splash-loader">
          <div className="splash-loader-bar" />
        </div>
      </div>
    </div>
  );
}

export function LoginPage({ onSuccess }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('Please enter both username and password.');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const res = await browserApi.appLogin(username.trim(), password);
      saveAppToken(res.token || '');
      onSuccess(res.user);
    } catch (err) {
      setError(err.message || 'Invalid username or password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-logo-wrap">
          <img src="/logo.jpg" alt="Multiple Logins" className="login-logo-img" />
        </div>
        <h1 className="login-heading">Multiple Logins</h1>
        <p className="login-subtitle">Sign in to access your secured browser &amp; groups</p>

        {error && <div className="login-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="login-field">
            <label htmlFor="ml-username">Username</label>
            <div className="login-input-wrap">
              <User size={16} color="#8ab4f8" />
              <input
                id="ml-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter username"
                autoComplete="username"
                autoFocus
              />
            </div>
          </div>

          <div className="login-field">
            <label htmlFor="ml-password">Password</label>
            <div className="login-input-wrap">
              <Lock size={16} color="#8ab4f8" />
              <input
                id="ml-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                autoComplete="current-password"
              />
              <button
                type="button"
                className="login-eye-btn"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          <button type="submit" className="login-submit-btn" disabled={busy}>
            {busy ? 'Signing in...' : 'Login'}
          </button>
        </form>

        <div className="login-footer">
          <ShieldCheck size={15} color="#34a853" />
          <span>Protected by scrypt &amp; isolated group containers</span>
        </div>
      </div>
    </div>
  );
}
