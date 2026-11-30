import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';

export default function Login() {
  const { user, loading, login, demoLogin } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [demoEnabled, setDemoEnabled] = useState(false);

  useEffect(() => {
    api('/auth/demo-available')
      .then((d) => setDemoEnabled(Boolean(d.enabled)))
      .catch(() => {});
  }, []);

  if (!loading && user) return <Navigate to="/inventory" replace />;

  async function onSubmit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await login(email, password);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  async function onDemo() {
    setError('');
    setBusy(true);
    try {
      await demoLogin();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <div className="center-screen">
      <form className="card login-card" onSubmit={onSubmit}>
        <h1 className="page-title">Sign in</h1>
        <p className="muted">Use the account your admin created for you.</p>

        <label className="field">
          <span>Email</span>
          <input
            className="input"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>

        <label className="field">
          <span>Password</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>

        {error && <div className="alert-danger" role="alert">{error}</div>}

        <button className="btn-primary" type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>

        {demoEnabled && (
          <>
            <div className="or-divider"><span>or</span></div>
            <button type="button" className="btn-secondary demo-btn" onClick={onDemo} disabled={busy}>
              Demo sign in
            </button>
            <p className="muted demo-note">
              Explore the app as an admin. Passwords and accounts can't be changed in the demo.
            </p>
          </>
        )}
      </form>
    </div>
  );
}