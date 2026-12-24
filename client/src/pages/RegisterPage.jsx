import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { useAuth } from '../context/AuthContext.jsx';
import ThemeSwitcher from '../components/common/ThemeSwitcher.jsx';
import '../components/Auth/Auth.css';

export default function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await register(username, password, displayName);
      navigate('/');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-screen">
      <div className="auth-theme-picker">
        <ThemeSwitcher up={false} />
      </div>
      <div className="auth-card">
        <div className="auth-logo">
          <img src="/ghost.svg" alt="" width="52" height="52" />
        </div>
        <h1>Create your account</h1>
        <p className="subtitle">Your agents run on this computer, with local AI</p>

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label>Display name</label>
            <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoFocus required />
          </div>
          <div className="field">
            <label>Username</label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value.toLowerCase())}
              placeholder="letters, numbers, . or _"
              required
            />
          </div>
          <div className="field">
            <label>Password</label>
            <input className="input" type="password" minLength={8} placeholder="at least 8 characters" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </div>
          {error && <p className="error-text">{error}</p>}
          <button className="btn primary auth-submit" disabled={busy} type="submit">
            {busy ? 'Creating account...' : 'Sign Up'}
          </button>
        </form>

        <div className="auth-switch">
          Already have an account?
          <Link to="/login" className="auth-switch-link">Log in</Link>
        </div>
      </div>
    </div>
  );
}
