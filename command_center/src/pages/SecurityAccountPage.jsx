import { useCallback, useEffect, useState } from 'react';
import {
  disableMfa,
  getMfaStatus,
  mfaEnrollConfirm,
  mfaEnrollStart,
  regenerateRecoveryCodes,
} from '../api/platformApi';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { downloadTextFile, formatDateTime, getApiError } from '../utils/format';

export default function SecurityAccountPage() {
  const { staff, refreshProfile, signOutAll } = useAuth();
  const [mfaStatus, setMfaStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Rotate authenticator
  const [rotPassword, setRotPassword] = useState('');
  const [rotCurrentOtp, setRotCurrentOtp] = useState('');
  const [rotSetup, setRotSetup] = useState(null);
  const [rotNewOtp, setRotNewOtp] = useState('');
  const [issuedCodes, setIssuedCodes] = useState([]);
  const [rotBusy, setRotBusy] = useState(false);

  // Regenerate recovery codes
  const [recPassword, setRecPassword] = useState('');
  const [recOtp, setRecOtp] = useState('');
  const [recBusy, setRecBusy] = useState(false);

  // Non-owner MFA disable
  const [disPassword, setDisPassword] = useState('');
  const [disOtp, setDisOtp] = useState('');
  const [disBusy, setDisBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getMfaStatus();
      setMfaStatus(res.data);
    } catch (err) {
      setError(getApiError(err, 'Unable to load MFA status.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    getMfaStatus()
      .then((res) => {
        if (active) setMfaStatus(res.data);
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load MFA status.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleStartRotation = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setRotBusy(true);
    try {
      const res = await mfaEnrollStart({ password: rotPassword, currentTotpCode: rotCurrentOtp.trim() });
      setRotSetup(res.data);
      setRotNewOtp('');
      setIssuedCodes([]);
    } catch (err) {
      setError(getApiError(err, 'Unable to start authenticator rotation.'));
    } finally {
      setRotBusy(false);
    }
  };

  const handleConfirmRotation = async (e) => {
    e.preventDefault();
    setError('');
    setRotBusy(true);
    try {
      const res = await mfaEnrollConfirm({ totpCode: rotNewOtp.trim() });
      setIssuedCodes(res.data.recoveryCodes || []);
      setRotSetup(null);
      setRotPassword('');
      setRotCurrentOtp('');
      setRotNewOtp('');
      setSuccess('Authenticator secret rotated and recovery codes refreshed.');
      await Promise.all([loadStatus(), refreshProfile()]);
    } catch (err) {
      setError(getApiError(err, 'Unable to confirm rotated authenticator.'));
    } finally {
      setRotBusy(false);
    }
  };

  const handleRegenerateCodes = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setRecBusy(true);
    try {
      const res = await regenerateRecoveryCodes({ password: recPassword, totpCode: recOtp.trim() });
      setIssuedCodes(res.data.recoveryCodes || []);
      setRecPassword('');
      setRecOtp('');
      setSuccess('New single-use recovery codes issued; previous codes are now invalid.');
      await loadStatus();
    } catch (err) {
      setError(getApiError(err, 'Unable to regenerate recovery codes.'));
    } finally {
      setRecBusy(false);
    }
  };

  const handleDisableMfa = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setDisBusy(true);
    try {
      await disableMfa({ password: disPassword, totpCode: disOtp.trim() });
      setSuccess('MFA disabled; all sessions signed out.');
      await signOutAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to disable MFA.'));
    } finally {
      setDisBusy(false);
    }
  };

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>My MFA & Session Security</h1>
          <p className="cc-muted">Manage authenticator device rotation, single-use recovery codes, and active sessions.</p>
        </div>
        <button type="button" className="cc-btn cc-btn-danger cc-btn-sm" onClick={signOutAll}>
          Sign Out All Devices
        </button>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {success && <div className="cc-alert cc-alert-success">{success}</div>}

      <div className="cc-panel">
        <div className="cc-header-row">
          <div>
            <h3>
              {staff?.name} <span className="cc-muted">({staff?.staff_code})</span>
            </h3>
            <p className="cc-muted">
              {staff?.email} · Role: {staff?.role_key}
            </p>
          </div>
          {!loading && mfaStatus && (
            <div className="cc-row">
              <StatusPill value={mfaStatus.mfa_enabled ? 'ACTIVE' : 'DISABLED'} />
              <span className="cc-pill cc-pill-info">{mfaStatus.remaining_recovery_codes} recovery codes left</span>
            </div>
          )}
        </div>
        {mfaStatus?.mfa_enrolled_at && (
          <p className="cc-muted" style={{ marginTop: 8 }}>
            Current authenticator enrolled: {formatDateTime(mfaStatus.mfa_enrolled_at)}
          </p>
        )}
        <div style={{ marginTop: 14 }}>
          <span className="cc-muted">Effective Permissions ({staff?.permissions?.length || 0}):</span>
          <div className="cc-row" style={{ marginTop: 8 }}>
            {(staff?.permissions || []).map((perm) => (
              <span key={perm} className="cc-pill">
                {perm}
              </span>
            ))}
          </div>
        </div>
      </div>

      {issuedCodes.length > 0 && (
        <div className="cc-panel">
          <div className="cc-header-row" style={{ marginBottom: 10 }}>
            <h3>Newly Issued Single-Use Recovery Codes</h3>
            <button
              type="button"
              className="cc-btn cc-btn-secondary cc-btn-sm"
              onClick={() =>
                downloadTextFile(
                  'checkchit-recovery-codes.txt',
                  ['CheckChit Command Center Single-Use Recovery Codes', '', ...issuedCodes].join('\n')
                )
              }
            >
              Download .txt
            </button>
          </div>
          <div className="cc-code-box" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
            {issuedCodes.map((code) => (
              <div key={code}>{code}</div>
            ))}
          </div>
        </div>
      )}

      <div className="cc-grid cc-grid-2">
        <div className="cc-panel">
          <h3 style={{ marginBottom: 10 }}>Rotate Authenticator App</h3>
          {!rotSetup ? (
            <form className="cc-form" onSubmit={handleStartRotation}>
              <div className="cc-field">
                <label htmlFor="cc-rot-pass">Current Password</label>
                <input
                  id="cc-rot-pass"
                  className="cc-input"
                  type="password"
                  value={rotPassword}
                  onChange={(e) => setRotPassword(e.target.value)}
                  required
                />
              </div>
              <div className="cc-field">
                <label htmlFor="cc-rot-cur-otp">Current 6-Digit Authenticator Code</label>
                <input
                  id="cc-rot-cur-otp"
                  className="cc-input"
                  inputMode="numeric"
                  maxLength={6}
                  value={rotCurrentOtp}
                  onChange={(e) => setRotCurrentOtp(e.target.value)}
                  required
                />
              </div>
              <button type="submit" className="cc-btn" disabled={rotBusy}>
                {rotBusy ? 'Preparing New Secret...' : 'Start Authenticator Rotation'}
              </button>
            </form>
          ) : (
            <form className="cc-form" onSubmit={handleConfirmRotation}>
              <div style={{ display: 'flex', justifyContent: 'center', background: '#fff', padding: 12, borderRadius: 10 }}>
                <img src={rotSetup.qrCodeDataUrl} alt="New TOTP QR" style={{ width: 170, height: 170 }} />
              </div>
              <div className="cc-code-box">{rotSetup.manualEntryKey}</div>
              <div className="cc-field">
                <label htmlFor="cc-rot-new-otp">Confirm with New 6-Digit Code</label>
                <input
                  id="cc-rot-new-otp"
                  className="cc-input"
                  inputMode="numeric"
                  maxLength={6}
                  value={rotNewOtp}
                  onChange={(e) => setRotNewOtp(e.target.value)}
                  required
                />
              </div>
              <div className="cc-row">
                <button type="submit" className="cc-btn" disabled={rotBusy}>
                  Confirm Rotation
                </button>
                <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setRotSetup(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>

        <div className="cc-form">
          <div className="cc-panel">
            <h3 style={{ marginBottom: 10 }}>Regenerate Recovery Codes</h3>
            <form className="cc-form" onSubmit={handleRegenerateCodes}>
              <div className="cc-field">
                <label htmlFor="cc-rec-pass">Current Password</label>
                <input
                  id="cc-rec-pass"
                  className="cc-input"
                  type="password"
                  value={recPassword}
                  onChange={(e) => setRecPassword(e.target.value)}
                  required
                />
              </div>
              <div className="cc-field">
                <label htmlFor="cc-rec-otp">6-Digit Authenticator Code</label>
                <input
                  id="cc-rec-otp"
                  className="cc-input"
                  inputMode="numeric"
                  maxLength={6}
                  value={recOtp}
                  onChange={(e) => setRecOtp(e.target.value)}
                  required
                />
              </div>
              <button type="submit" className="cc-btn cc-btn-secondary" disabled={recBusy}>
                {recBusy ? 'Regenerating...' : 'Generate 10 New Recovery Codes'}
              </button>
            </form>
          </div>

          <div className="cc-panel">
            <h3 style={{ marginBottom: 8 }}>Disable MFA (Staff Policy)</h3>
            {staff?.role_key === 'PLATFORM_OWNER' ? (
              <div className="cc-alert cc-alert-info">
                Platform Owner accounts require mandatory MFA at all times and cannot disable MFA. You can rotate your authenticator device at any time.
              </div>
            ) : (
              <form className="cc-form" onSubmit={handleDisableMfa}>
                <div className="cc-field">
                  <label htmlFor="cc-dis-pass">Password</label>
                  <input
                    id="cc-dis-pass"
                    className="cc-input"
                    type="password"
                    value={disPassword}
                    onChange={(e) => setDisPassword(e.target.value)}
                    required
                  />
                </div>
                <div className="cc-field">
                  <label htmlFor="cc-dis-otp">6-Digit Authenticator Code</label>
                  <input
                    id="cc-dis-otp"
                    className="cc-input"
                    inputMode="numeric"
                    maxLength={6}
                    value={disOtp}
                    onChange={(e) => setDisOtp(e.target.value)}
                    required
                  />
                </div>
                <button type="submit" className="cc-btn cc-btn-danger" disabled={disBusy}>
                  {disBusy ? 'Disabling...' : 'Disable MFA'}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
