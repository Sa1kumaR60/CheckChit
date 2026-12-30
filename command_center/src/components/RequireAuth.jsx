import { useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getApiError } from '../utils/format';

function ForcedPasswordChangeGate() {
  const { staff, completeRequiredPasswordChange, signOut } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (newPassword.length < 12) {
      setError('New password must be at least 12 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await completeRequiredPasswordChange({ currentPassword, newPassword });
    } catch (err) {
      setError(getApiError(err, 'Unable to update required password.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cc-auth-wrap">
      <div className="cc-auth-card" style={{ maxWidth: 440 }}>
        <div className="cc-brand" style={{ marginBottom: 12 }}>
          <div className="cc-brand-badge">CC</div>
          <div>
            <h2>Password Rotation Required</h2>
            <p className="cc-muted">{staff?.email} · Direct-provisioned account</p>
          </div>
        </div>
        <div className="cc-alert cc-alert-warning" style={{ marginBottom: 12 }}>
          Rotate your temporary administrative password before accessing Command Center.
        </div>
        {error && <div className="cc-alert cc-alert-error">{error}</div>}
        <form className="cc-form" onSubmit={handleSubmit}>
          <div className="cc-field">
            <label htmlFor="cc-rot-current">Current Temporary Password</label>
            <input
              id="cc-rot-current"
              className="cc-input"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </div>
          <div className="cc-field">
            <label htmlFor="cc-rot-new">New Password (min 12 chars)</label>
            <input
              id="cc-rot-new"
              className="cc-input"
              type="password"
              minLength={12}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
          </div>
          <div className="cc-field">
            <label htmlFor="cc-rot-confirm">Confirm New Password</label>
            <input
              id="cc-rot-confirm"
              className="cc-input"
              type="password"
              minLength={12}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
            />
          </div>
          <div className="cc-row" style={{ justifyContent: 'space-between' }}>
            <button type="button" className="cc-btn cc-btn-secondary" onClick={signOut}>
              Sign Out
            </button>
            <button type="submit" className="cc-btn" disabled={busy}>
              {busy ? 'Updating...' : 'Update Password & Continue'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function RequireAuth({ children }) {
  const { staff, isAuthenticated, initializing } = useAuth();
  const location = useLocation();

  if (initializing) {
    return (
      <div className="cc-auth-page">
        <div className="cc-panel">Verifying Command Center session...</div>
      </div>
    );
  }
  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }
  if (staff?.must_change_password) {
    return <ForcedPasswordChangeGate />;
  }
  return children;
}

export function RequirePermission({ anyOf = [], children }) {
  const { hasAnyPermission, isAuthenticated } = useAuth();
  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }
  if (anyOf.length > 0 && !hasAnyPermission(...anyOf)) {
    return (
      <div className="cc-panel">
        <h2>Access Denied (403)</h2>
        <p className="cc-muted" style={{ marginTop: 8 }}>
          Your role or individual permission overrides do not authorize access to this Command Center module.
        </p>
      </div>
    );
  }
  return children;
}
