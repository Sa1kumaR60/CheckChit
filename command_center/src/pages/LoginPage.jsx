import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { mfaEnrollStart } from '../api/platformApi';
import { useAuth } from '../context/AuthContext';

export default function LoginPage() {
  const { isAuthenticated, staff, sessionNotice, signIn, verifyChallenge, verifyRecovery, confirmBootstrapEnrollment } =
    useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const destination = location.state?.from || '/';

  const [mode, setMode] = useState('LOGIN'); // LOGIN | CHALLENGE | RECOVERY | ENROLL_START | ENROLL_CONFIRM | ENROLL_DONE
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challengeToken, setChallengeToken] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [enrollmentToken, setEnrollmentToken] = useState('');
  const [enrollData, setEnrollData] = useState(null);
  const [issuedCodes, setIssuedCodes] = useState([]);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);

  if (isAuthenticated && mode !== 'ENROLL_DONE') {
    const landing = staff?.permissions?.includes('platform.analytics.read') ? destination : '/account/security';
    return <Navigate to={landing} replace />;
  }

  const handlePasswordSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setInfo('');
    setBusy(true);
    try {
      const res = await signIn({ email: email.trim(), password });
      if (res.step === 'MFA_CHALLENGE') {
        setChallengeToken(res.challengeToken);
        setTotpCode('');
        setMode('CHALLENGE');
      } else {
        navigate(res.staff?.permissions?.includes('platform.analytics.read') ? destination : '/account/security', {
          replace: true,
        });
      }
    } catch (err) {
      const data = err?.response?.data;
      if (err?.response?.status === 403 && data?.code === 'PLATFORM_MFA_REQUIRED') {
        setInfo(
          'MFA enrollment is required before signing in. Enter your administrator-issued enrollment token on the Enrollment tab.'
        );
      }
      setError(data?.message || 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  };

  const handleChallengeVerify = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await verifyChallenge({ challengeToken, totpCode: totpCode.trim() });
      navigate(data.staff?.permissions?.includes('platform.analytics.read') ? destination : '/account/security', {
        replace: true,
      });
    } catch (err) {
      setError(err?.response?.data?.message || 'Invalid verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecoveryVerify = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await verifyRecovery({ challengeToken, recoveryCode: recoveryCode.trim() });
      navigate(data.staff?.permissions?.includes('platform.analytics.read') ? destination : '/account/security', {
        replace: true,
      });
    } catch (err) {
      setError(err?.response?.data?.message || 'Invalid or used recovery code.');
    } finally {
      setBusy(false);
    }
  };

  const handleStartBootstrapEnroll = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await mfaEnrollStart({
        enrollmentToken: enrollmentToken.trim(),
        password,
      });
      setEnrollData(res.data);
      setTotpCode('');
      setMode('ENROLL_CONFIRM');
    } catch (err) {
      setError(err?.response?.data?.message || 'Unable to initiate MFA enrollment.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmBootstrapEnroll = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await confirmBootstrapEnrollment({
        enrollmentToken: enrollmentToken.trim(),
        totpCode: totpCode.trim(),
      });
      setIssuedCodes(data.recoveryCodes || []);
      setMode('ENROLL_DONE');
    } catch (err) {
      setError(err?.response?.data?.message || 'Unable to confirm authenticator setup.');
    } finally {
      setBusy(false);
    }
  };

  const downloadRecoveryCodes = () => {
    const content = [
      'CheckChit Command Center Single-Use Recovery Codes',
      'Store these codes in an encrypted password manager. Each code can only be used once.',
      '',
      ...issuedCodes,
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'checkchit-command-center-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="cc-auth-page">
      <div className="cc-auth-card">
        <div className="cc-brand">
          <div className="cc-brand-badge">CC</div>
          <div>
            <h2>CheckChit Command Center</h2>
            <p className="cc-muted">Platform Owner & Authorized Staff Access Only</p>
          </div>
        </div>

        {sessionNotice && <div className="cc-alert cc-alert-info" style={{ marginBottom: 12 }}>{sessionNotice}</div>}
        {error && <div className="cc-alert cc-alert-error" style={{ marginBottom: 12 }}>{error}</div>}
        {info && <div className="cc-alert cc-alert-warning" style={{ marginBottom: 12 }}>{info}</div>}

        {(mode === 'LOGIN' || mode === 'ENROLL_START') && (
          <div className="cc-tabs" style={{ marginBottom: 16 }}>
            <button
              type="button"
              className={`cc-tab ${mode === 'LOGIN' ? 'active' : ''}`}
              onClick={() => {
                setError('');
                setMode('LOGIN');
              }}
            >
              Staff Sign In
            </button>
            <button
              type="button"
              className={`cc-tab ${mode === 'ENROLL_START' ? 'active' : ''}`}
              onClick={() => {
                setError('');
                setMode('ENROLL_START');
              }}
            >
              Enroll MFA Token
            </button>
          </div>
        )}

        {mode === 'LOGIN' && (
          <form className="cc-form" onSubmit={handlePasswordSubmit}>
            <div className="cc-field">
              <label htmlFor="cc-email">Staff Email or Code</label>
              <input
                id="cc-email"
                className="cc-input"
                type="text"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="cc-field">
              <label htmlFor="cc-password">Password</label>
              <input
                id="cc-password"
                className="cc-input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="cc-btn" disabled={busy}>
              {busy ? 'Signing In...' : 'Continue'}
            </button>
          </form>
        )}

        {mode === 'CHALLENGE' && (
          <form className="cc-form" onSubmit={handleChallengeVerify}>
            <p className="cc-muted">Enter the 6-digit code from Google Authenticator or Microsoft Authenticator.</p>
            <div className="cc-field">
              <label htmlFor="cc-totp">Authenticator Code</label>
              <input
                id="cc-totp"
                className="cc-input"
                inputMode="numeric"
                maxLength={6}
                placeholder="123456"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="cc-btn" disabled={busy}>
              {busy ? 'Verifying...' : 'Verify & Sign In'}
            </button>
            <div className="cc-row" style={{ justifyContent: 'space-between' }}>
              <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => setMode('RECOVERY')}>
                Use Recovery Code
              </button>
              <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => setMode('LOGIN')}>
                Back
              </button>
            </div>
          </form>
        )}

        {mode === 'RECOVERY' && (
          <form className="cc-form" onSubmit={handleRecoveryVerify}>
            <p className="cc-muted">
              Enter a single-use recovery code (`XXXXX-XXXXX`). Existing sessions will be revoked upon recovery login.
            </p>
            <div className="cc-field">
              <label htmlFor="cc-recovery">Recovery Code</label>
              <input
                id="cc-recovery"
                className="cc-input"
                placeholder="ABCDE-FGHIJ"
                value={recoveryCode}
                onChange={(e) => setRecoveryCode(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="cc-btn" disabled={busy}>
              {busy ? 'Verifying...' : 'Sign In with Recovery Code'}
            </button>
            <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => setMode('CHALLENGE')}>
              Back to Authenticator Code
            </button>
          </form>
        )}

        {mode === 'ENROLL_START' && (
          <form className="cc-form" onSubmit={handleStartBootstrapEnroll}>
            <p className="cc-muted">
              Initial MFA enrollment requires a single-use authorization token from Platform Owner or host bootstrap CLI,
              plus your staff password.
            </p>
            <div className="cc-field">
              <label htmlFor="cc-enroll-token">Authorized Enrollment Token</label>
              <input
                id="cc-enroll-token"
                className="cc-input"
                placeholder="cc_mfa_enr_..."
                value={enrollmentToken}
                onChange={(e) => setEnrollmentToken(e.target.value)}
                required
              />
            </div>
            <div className="cc-field">
              <label htmlFor="cc-enroll-password">Account Password</label>
              <input
                id="cc-enroll-password"
                className="cc-input"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="cc-btn" disabled={busy}>
              {busy ? 'Generating Secret...' : 'Generate Authenticator QR'}
            </button>
          </form>
        )}

        {mode === 'ENROLL_CONFIRM' && enrollData && (
          <form className="cc-form" onSubmit={handleConfirmBootstrapEnroll}>
            <p className="cc-muted">
              Scan this QR code in Google Authenticator or Microsoft Authenticator, then enter the live 6-digit code.
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', background: '#fff', padding: 12, borderRadius: 10 }}>
              <img src={enrollData.qrCodeDataUrl} alt="TOTP QR Code" style={{ width: 180, height: 180 }} />
            </div>
            <div className="cc-field">
              <label>Manual Setup Key ({enrollData.accountName})</label>
              <div className="cc-code-box">{enrollData.manualEntryKey}</div>
            </div>
            <div className="cc-field">
              <label htmlFor="cc-confirm-otp">6-Digit Authenticator Code</label>
              <input
                id="cc-confirm-otp"
                className="cc-input"
                inputMode="numeric"
                maxLength={6}
                placeholder="123456"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                required
              />
            </div>
            <button type="submit" className="cc-btn" disabled={busy}>
              {busy ? 'Confirming...' : 'Activate MFA & Enter Workspace'}
            </button>
          </form>
        )}

        {mode === 'ENROLL_DONE' && (
          <div className="cc-form">
            <div className="cc-alert cc-alert-success">MFA is now active! Save your single-use recovery codes now.</div>
            <div className="cc-code-box" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              {issuedCodes.map((code) => (
                <div key={code}>{code}</div>
              ))}
            </div>
            <div className="cc-row">
              <button type="button" className="cc-btn cc-btn-secondary" onClick={downloadRecoveryCodes}>
                Download .txt
              </button>
              <button
                type="button"
                className="cc-btn"
                onClick={() =>
                  navigate(staff?.permissions?.includes('platform.analytics.read') ? '/' : '/account/security', {
                    replace: true,
                  })
                }
              >
                Continue to Dashboard
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
