import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  acceptInvitation,
  mfaEnrollStart,
  verifyInvitation,
} from '../api/platformApi';
import { useAuth } from '../context/AuthContext';
import { getApiError } from '../utils/format';

function readFragmentToken() {
  const hash = window.location.hash ? window.location.hash.replace(/^#/, '').trim() : '';
  if (hash) return hash;
  const params = new URLSearchParams(window.location.search);
  return (params.get('token') || '').trim();
}

export default function AcceptInvitationPage() {
  const navigate = useNavigate();
  const { confirmBootstrapEnrollment } = useAuth();
  const [token] = useState(readFragmentToken);
  const [step, setStep] = useState('VERIFYING'); // VERIFYING | PASSWORD | MFA_SCAN | DONE | ERROR
  const [inviteInfo, setInviteInfo] = useState(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [mfaToken, setMfaToken] = useState('');
  const [qrData, setQrData] = useState(null);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (window.location.hash || window.location.search) {
      window.history.replaceState(null, '', '/accept-invitation');
    }
    if (!token) {
      Promise.resolve().then(() => {
        setError('Missing invitation token. Open the exact one-time invitation link shared with you.');
        setStep('ERROR');
      });
      return;
    }
    let active = true;
    verifyInvitation({ token })
      .then((res) => {
        if (!active) return;
        setInviteInfo(res.data);
        setStep('PASSWORD');
      })
      .catch((err) => {
        if (!active) return;
        setError(getApiError(err, 'Invitation token is invalid or expired.'));
        setStep('ERROR');
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleAcceptSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (password.length < 12) {
      setError('Password must be at least 12 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const acceptRes = await acceptInvitation({ token, password, phone: phone.trim() || undefined });
      const enrollTok = acceptRes.data.mfaEnrollmentToken;
      setMfaToken(enrollTok);
      const startRes = await mfaEnrollStart({ enrollmentToken: enrollTok, password });
      setQrData(startRes.data);
      setStep('MFA_SCAN');
    } catch (err) {
      setError(getApiError(err, 'Unable to accept invitation.'));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmMfa = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await confirmBootstrapEnrollment({ enrollmentToken: mfaToken, totpCode: totpCode.trim() });
      setRecoveryCodes(data.recoveryCodes || []);
      setStep('DONE');
    } catch (err) {
      setError(getApiError(err, 'Invalid authenticator code.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cc-auth-wrap">
      <div className="cc-auth-card" style={{ maxWidth: 480 }}>
        <div className="cc-brand" style={{ marginBottom: 16 }}>
          <div className="cc-brand-badge">CC</div>
          <div>
            <h2>Employee Invitation Onboarding</h2>
            <p className="cc-muted">Single-use invitation · Mandatory TOTP MFA activation</p>
          </div>
        </div>

        {error && <div className="cc-alert cc-alert-error">{error}</div>}

        {step === 'VERIFYING' && <div className="cc-empty">Verifying invitation token...</div>}

        {step === 'ERROR' && (
          <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="cc-btn cc-btn-secondary" onClick={() => navigate('/login')}>
              Go to Sign In
            </button>
          </div>
        )}

        {step === 'PASSWORD' && inviteInfo && (
          <form className="cc-form" onSubmit={handleAcceptSubmit}>
            <div className="cc-alert cc-alert-info">
              <div><strong>{inviteInfo.full_name}</strong> ({inviteInfo.email})</div>
              <div className="cc-muted">
                {inviteInfo.department_name} · {inviteInfo.job_title} ({inviteInfo.role_key}) · {inviteInfo.employment_type}
              </div>
              {inviteInfo.is_rehire && <div className="cc-pill cc-pill-warning" style={{ marginTop: 4 }}>Rehire Reactivation</div>}
            </div>
            <div className="cc-field">
              <label htmlFor="cc-inv-password">Create Password (min 12 chars)</label>
              <input
                id="cc-inv-password"
                className="cc-input"
                type="password"
                minLength={12}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            <div className="cc-field">
              <label htmlFor="cc-inv-confirm">Confirm Password</label>
              <input
                id="cc-inv-confirm"
                className="cc-input"
                type="password"
                minLength={12}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
              />
            </div>
            <div className="cc-field">
              <label htmlFor="cc-inv-phone">Phone (Optional)</label>
              <input
                id="cc-inv-phone"
                className="cc-input"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91..."
              />
            </div>
            <button type="submit" className="cc-btn" disabled={busy}>
              {busy ? 'Creating Account...' : 'Create Credentials & Continue to MFA'}
            </button>
          </form>
        )}

        {step === 'MFA_SCAN' && qrData && (
          <form className="cc-form" onSubmit={handleConfirmMfa}>
            <div className="cc-alert cc-alert-warning">
              Account status is <strong>PENDING_MFA</strong>. Complete TOTP verification to activate access.
            </div>
            <div style={{ textAlign: 'center' }}>
              <img src={qrData.qrCodeDataUrl} alt="TOTP QR Code" style={{ width: 180, height: 180, borderRadius: 8 }} />
            </div>
            <div className="cc-field">
              <label>Manual Setup Key</label>
              <div className="cc-code-box">{qrData.manualEntryKey}</div>
            </div>
            <div className="cc-field">
              <label htmlFor="cc-inv-totp">6-Digit Authenticator Code</label>
              <input
                id="cc-inv-totp"
                className="cc-input"
                inputMode="numeric"
                maxLength={6}
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="cc-btn" disabled={busy}>
              {busy ? 'Activating...' : 'Verify & Activate Account'}
            </button>
          </form>
        )}

        {step === 'DONE' && (
          <div className="cc-form">
            <div className="cc-alert cc-alert-success">
              MFA is active and your Command Center account is now <strong>ACTIVE</strong>!
            </div>
            {recoveryCodes.length > 0 && (
              <div className="cc-field">
                <label>Save Single-Use Recovery Codes</label>
                <div className="cc-code-box" style={{ whiteSpace: 'pre-wrap' }}>
                  {recoveryCodes.join('\n')}
                </div>
              </div>
            )}
            <button type="button" className="cc-btn" onClick={() => navigate('/')}>
              Continue to Dashboard
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
