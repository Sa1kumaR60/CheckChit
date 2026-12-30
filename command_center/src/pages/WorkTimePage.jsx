import { useCallback, useEffect, useState } from 'react';
import {
  acknowledgeManualWorkTime,
  createWorkSessionDispute,
  getMyWorkTime,
  getWorkTimeSummaryReport,
  listWorkSessionDisputes,
  pairCompanionDevice,
  pauseWorkSession,
  recordManualWorkTime,
  resumeWorkSession,
  reviewWorkSessionDispute,
  revokeCompanionDevice,
  runWorkActivityRetention,
  startWorkSession,
  stopWorkSession,
  updateApprovedWorkApp,
  updateWorkPolicy,
} from '../api/platformApi';
import { useAuth } from '../context/AuthContext';

function fmtSec(sec) {
  const s = Math.max(0, Number(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${m}m`;
}

export default function WorkTimePage() {
  const { hasPermission } = useAuth();
  const canTeam = hasPermission('platform.worktime.read');
  const canManageApps = hasPermission('platform.worktime.apps.manage');

  const [tab, setTab] = useState('my');
  const [myData, setMyData] = useState({
    policy: null,
    activeSession: null,
    sessions: [],
    recentEvents: [],
    disputes: [],
    approvedApps: [],
    companionDevices: [],
  });
  const [summaryData, setSummaryData] = useState({ disclaimer: '', summary: [], pendingManualAcknowledgements: [] });
  const [teamDisputes, setTeamDisputes] = useState([]);

  const [workCategory, setWorkCategory] = useState('OPERATIONS');
  const [workSummary, setWorkSummary] = useState('');
  const [manualMinutes, setManualMinutes] = useState(60);
  const [manualCategory, setManualCategory] = useState('MEETING_CALL');
  const [manualSummary, setManualSummary] = useState('');

  const [disputeSessionId, setDisputeSessionId] = useState('');
  const [disputeType, setDisputeType] = useState('MISSED_TIME');
  const [disputeDesc, setDisputeDesc] = useState('');

  const [deviceName, setDeviceName] = useState('');
  const [osPlatform, setOsPlatform] = useState('WINDOWS');
  const [ownershipType, setOwnershipType] = useState('COMPANY');
  const [consentAccepted, setConsentAccepted] = useState(false);

  const [idleInput, setIdleInput] = useState(10);
  const [retentionInput, setRetentionInput] = useState(90);

  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadData = useCallback(async () => {
    setErrorMsg('');
    try {
      const meRes = await getMyWorkTime();
      setMyData(meRes.data);
      if (meRes.data?.policy) {
        setIdleInput(Number(meRes.data.policy.idle_threshold_minutes || 10));
        setRetentionInput(Number(meRes.data.policy.activity_retention_days || 90));
      }
      if (canTeam) {
        const [sumRes, dspRes] = await Promise.all([getWorkTimeSummaryReport({}), listWorkSessionDisputes()]);
        setSummaryData(sumRes.data);
        setTeamDisputes(dspRes.data?.disputes || []);
      }
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to load work-time data.');
    }
  }, [canTeam]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  const handleAction = async (fn, successMsg) => {
    setErrorMsg('');
    setStatusMsg('');
    try {
      await fn();
      setStatusMsg(successMsg);
      window.dispatchEvent(new Event('cc-worktime-changed'));
      await loadData();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Action failed.');
    }
  };

  const submitManual = async (e) => {
    e.preventDefault();
    await handleAction(
      () =>
        recordManualWorkTime({
          work_category: manualCategory,
          duration_minutes: Number(manualMinutes),
          work_summary: manualSummary,
        }),
      Number(manualMinutes) > 240
        ? 'Manual time submitted (pending manager acknowledgement since >4 hours).'
        : 'Manual task time recorded.'
    );
    setManualSummary('');
  };

  const submitDispute = async (e) => {
    e.preventDefault();
    if (!disputeSessionId) return;
    await handleAction(
      () =>
        createWorkSessionDispute(disputeSessionId, {
          dispute_type: disputeType,
          description: disputeDesc,
        }),
      'Inaccuracy dispute submitted for review.'
    );
    setDisputeDesc('');
    setDisputeSessionId('');
  };

  const active = myData.activeSession;

  return (
    <div className="cc-stack" style={{ gap: 16 }}>
      <div className="cc-page-header">
        <div>
          <h1 className="cc-page-title">Interactive Work-Time & Integrations</h1>
          <p className="cc-muted">
            Explicitly started work sessions only. Zero keylogging, screenshots, webcam, mic, personal history, or GPS tracking.
          </p>
        </div>
        <div className="cc-row" style={{ gap: 8 }}>
          <button type="button" className={`cc-btn ${tab === 'my' ? 'cc-btn-primary' : 'cc-btn-secondary'} cc-btn-sm`} onClick={() => setTab('my')}>
            My Work Sessions
          </button>
          {canTeam && (
            <button type="button" className={`cc-btn ${tab === 'team' ? 'cc-btn-primary' : 'cc-btn-secondary'} cc-btn-sm`} onClick={() => setTab('team')}>
              Team Summary & Ack
            </button>
          )}
          <button type="button" className={`cc-btn ${tab === 'apps' ? 'cc-btn-primary' : 'cc-btn-secondary'} cc-btn-sm`} onClick={() => setTab('apps')}>
            Apps & Privacy
          </button>
        </div>
      </div>

      {statusMsg && <div className="cc-alert cc-alert-success">{statusMsg}</div>}
      {errorMsg && <div className="cc-alert cc-alert-danger">{errorMsg}</div>}

      {tab === 'my' && (
        <div className="cc-stack" style={{ gap: 16 }}>
          <div className="cc-panel" style={{ padding: 16 }}>
            <div className="cc-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <div style={{ fontWeight: 700 }}>
                  Session Status: <span className="cc-pill cc-pill-info">{active ? active.status : 'STOPPED'}</span>
                </div>
                {active && (
                  <div className="cc-muted" style={{ fontSize: '0.82rem', marginTop: 4 }}>
                    Category: {active.work_category} · Interactive: {fmtSec(active.interactive_seconds)} · Idle: {fmtSec(active.idle_seconds)} · Actions: {active.domain_action_count}
                  </div>
                )}
              </div>

              <div className="cc-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {!active && (
                  <>
                    <select className="cc-input" style={{ width: 'auto' }} value={workCategory} onChange={(e) => setWorkCategory(e.target.value)}>
                      <option value="OPERATIONS">Operations</option>
                      <option value="SUPPORT_TICKET">Support Ticket</option>
                      <option value="ENGINEERING">Engineering</option>
                      <option value="DOCS">Documentation</option>
                      <option value="CAMPAIGNS">Campaigns</option>
                    </select>
                    <input className="cc-input" style={{ width: 200 }} placeholder="Optional work focus" value={workSummary} onChange={(e) => setWorkSummary(e.target.value)} />
                    <button
                      id="cc-wt-start"
                      type="button"
                      className="cc-btn cc-btn-primary"
                      onClick={() => handleAction(() => startWorkSession({ work_category: workCategory, work_summary: workSummary || undefined }), 'Interactive work session started.')}
                    >
                      Start Session
                    </button>
                  </>
                )}
                {active?.status === 'ACTIVE' && (
                  <>
                    <button id="cc-wt-pause" type="button" className="cc-btn cc-btn-secondary" onClick={() => handleAction(() => pauseWorkSession(active.session_id), 'Session paused.')}>
                      Pause
                    </button>
                    <button id="cc-wt-stop" type="button" className="cc-btn cc-btn-danger" onClick={() => handleAction(() => stopWorkSession(active.session_id), 'Session stopped.')}>
                      Stop
                    </button>
                  </>
                )}
                {active?.status === 'PAUSED' && (
                  <>
                    <button id="cc-wt-resume" type="button" className="cc-btn cc-btn-primary" onClick={() => handleAction(() => resumeWorkSession(active.session_id), 'Session resumed.')}>
                      Resume
                    </button>
                    <button id="cc-wt-stop" type="button" className="cc-btn cc-btn-danger" onClick={() => handleAction(() => stopWorkSession(active.session_id), 'Session stopped.')}>
                      Stop
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          <form onSubmit={submitManual} className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Log Manual Task Time (Meetings, Calls, Offline Work)</h3>
            <div className="cc-grid-3" style={{ gap: 10 }}>
              <label>
                Category
                <select className="cc-input" value={manualCategory} onChange={(e) => setManualCategory(e.target.value)}>
                  <option value="MEETING_CALL">Meeting / Call</option>
                  <option value="MANUAL_TASK">Offline / Manual Task</option>
                  <option value="OPERATIONS">Operations</option>
                </select>
              </label>
              <label>
                Duration (minutes, max 480; &gt;240 requires ack)
                <input id="cc-wt-manual-min" type="number" min={1} max={480} required className="cc-input" value={manualMinutes} onChange={(e) => setManualMinutes(e.target.value)} />
              </label>
              <label>
                Mandatory Work Summary
                <input id="cc-wt-manual-sum" required minLength={5} className="cc-input" value={manualSummary} onChange={(e) => setManualSummary(e.target.value)} placeholder="Describe completed work..." />
              </label>
            </div>
            <button id="cc-wt-manual-submit" type="submit" className="cc-btn cc-btn-primary cc-btn-sm" style={{ marginTop: 10 }}>
              Record Manual Time
            </button>
          </form>

          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>My Work Sessions</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Mode</th>
                  <th>Category</th>
                  <th>Status</th>
                  <th>Interactive</th>
                  <th>Manual (Ack)</th>
                  <th>Idle</th>
                </tr>
              </thead>
              <tbody>
                {myData.sessions.map((s) => (
                  <tr key={s.session_id}>
                    <td>#{s.session_id}</td>
                    <td>{s.recording_mode}</td>
                    <td>{s.work_category}</td>
                    <td>{s.status}</td>
                    <td>{fmtSec(s.interactive_seconds)}</td>
                    <td>{fmtSec(s.manual_seconds)} ({s.ack_status})</td>
                    <td>{fmtSec(s.idle_seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form onSubmit={submitDispute} className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Report Inaccurate Activity Record</h3>
            <div className="cc-grid-3" style={{ gap: 10 }}>
              <label>
                Session
                <select className="cc-input" value={disputeSessionId} onChange={(e) => setDisputeSessionId(e.target.value)}>
                  <option value="">Select session...</option>
                  {myData.sessions.map((s) => (
                    <option key={s.session_id} value={s.session_id}>#{s.session_id} ({s.work_category})</option>
                  ))}
                </select>
              </label>
              <label>
                Issue Type
                <select className="cc-input" value={disputeType} onChange={(e) => setDisputeType(e.target.value)}>
                  <option value="MISSED_TIME">Missed Time</option>
                  <option value="FALSE_IDLE">False Idle</option>
                  <option value="APP_SYNC_ERROR">App Sync Error</option>
                  <option value="OTHER">Other</option>
                </select>
              </label>
              <label>
                Description
                <input required minLength={10} className="cc-input" value={disputeDesc} onChange={(e) => setDisputeDesc(e.target.value)} placeholder="Explain inaccuracy..." />
              </label>
            </div>
            <button type="submit" className="cc-btn cc-btn-secondary cc-btn-sm" style={{ marginTop: 10 }}>Submit Dispute</button>
          </form>
        </div>
      )}

      {tab === 'team' && canTeam && (
        <div className="cc-stack" style={{ gap: 16 }}>
          <div className="cc-alert cc-alert-info">{summaryData.disclaimer}</div>
          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Team Work-Time Summary (Separated Metrics)</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Interactive</th>
                  <th>Idle</th>
                  <th>Confirmed Manual</th>
                  <th>Pending Ack Manual</th>
                  <th>Rejected Manual</th>
                  <th>Domain / Ext Output</th>
                </tr>
              </thead>
              <tbody>
                {summaryData.summary.map((r) => (
                  <tr key={r.staff_id}>
                    <td>{r.name} ({r.staff_code})</td>
                    <td>{fmtSec(r.interactive_seconds)}</td>
                    <td>{fmtSec(r.idle_seconds)}</td>
                    <td>{fmtSec(r.confirmed_manual_seconds)}</td>
                    <td>{fmtSec(r.pending_ack_manual_seconds)}</td>
                    <td>{fmtSec(r.rejected_manual_seconds)}</td>
                    <td>{r.domain_action_count} / {r.external_output_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Pending Manual Time Acknowledgements (&gt;4 Hours)</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Employee</th>
                  <th>Duration</th>
                  <th>Summary</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {summaryData.pendingManualAcknowledgements.map((p) => (
                  <tr key={p.session_id}>
                    <td>#{p.session_id}</td>
                    <td>{p.staff_name}</td>
                    <td>{fmtSec(p.manual_seconds)}</td>
                    <td>{p.work_summary}</td>
                    <td>
                      <div className="cc-row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="cc-btn cc-btn-primary cc-btn-sm"
                          onClick={() => handleAction(() => acknowledgeManualWorkTime(p.session_id, { decision: 'ACKNOWLEDGED', note: 'Acknowledged' }), 'Manual entry acknowledged.')}
                        >
                          Acknowledge
                        </button>
                        <button
                          type="button"
                          className="cc-btn cc-btn-danger cc-btn-sm"
                          onClick={() => handleAction(() => acknowledgeManualWorkTime(p.session_id, { decision: 'REJECTED', note: 'Rejected after review' }), 'Manual entry rejected.')}
                        >
                          Reject
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {summaryData.pendingManualAcknowledgements.length === 0 && (
                  <tr><td colSpan={5} className="cc-muted">No pending manual acknowledgements.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Activity Inaccuracy Disputes</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Employee</th>
                  <th>Type</th>
                  <th>Description</th>
                  <th>Status</th>
                  <th>Review</th>
                </tr>
              </thead>
              <tbody>
                {teamDisputes.map((d) => (
                  <tr key={d.dispute_id}>
                    <td>{d.dispute_code}</td>
                    <td>{d.staff_name}</td>
                    <td>{d.dispute_type}</td>
                    <td>{d.description}</td>
                    <td>{d.status}</td>
                    <td>
                      {d.status === 'OPEN' && (
                        <div className="cc-row" style={{ gap: 6 }}>
                          <button type="button" className="cc-btn cc-btn-primary cc-btn-sm" onClick={() => handleAction(() => reviewWorkSessionDispute(d.dispute_id, { decision: 'REVIEWED_APPROVED', review_note: 'Verified and accepted' }), 'Dispute approved.')}>Approve</button>
                          <button type="button" className="cc-btn cc-btn-danger cc-btn-sm" onClick={() => handleAction(() => reviewWorkSessionDispute(d.dispute_id, { decision: 'REVIEWED_REJECTED', review_note: 'Record confirmed accurate' }), 'Dispute rejected.')}>Reject</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'apps' && (
        <div className="cc-stack" style={{ gap: 16 }}>
          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Approved Work Applications</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>App</th>
                  <th>Mode</th>
                  <th>Status</th>
                  {canManageApps && <th>Control</th>}
                </tr>
              </thead>
              <tbody>
                {myData.approvedApps.map((a) => (
                  <tr key={a.app_key}>
                    <td>{a.display_name} ({a.app_key})</td>
                    <td>{a.integration_mode}</td>
                    <td>{a.is_enabled ? 'ENABLED' : 'DISABLED'}</td>
                    {canManageApps && (
                      <td>
                        {a.app_key !== 'command_center' && (
                          <button
                            type="button"
                            className="cc-btn cc-btn-secondary cc-btn-sm"
                            onClick={() => handleAction(() => updateApprovedWorkApp(a.app_key, { is_enabled: !a.is_enabled }), `${a.display_name} updated.`)}
                          >
                            {a.is_enabled ? 'Disable' : 'Enable'}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {canManageApps && (
            <div className="cc-panel" style={{ padding: 16 }}>
              <h3 style={{ marginTop: 0 }}>Work-Time Policy & 90-Day Retention</h3>
              <div className="cc-row" style={{ gap: 10, flexWrap: 'wrap' }}>
                <label>
                  Idle Threshold (5–15 min)
                  <input type="number" min={5} max={15} className="cc-input" style={{ width: 110 }} value={idleInput} onChange={(e) => setIdleInput(e.target.value)} />
                </label>
                <label>
                  Raw Event Retention (days &ge;30)
                  <input type="number" min={30} max={3650} className="cc-input" style={{ width: 130 }} value={retentionInput} onChange={(e) => setRetentionInput(e.target.value)} />
                </label>
                <button type="button" className="cc-btn cc-btn-primary cc-btn-sm" onClick={() => handleAction(() => updateWorkPolicy({ idle_threshold_minutes: Number(idleInput), activity_retention_days: Number(retentionInput) }), 'Policy updated.')}>
                  Save Policy
                </button>
                <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleAction(() => runWorkActivityRetention({ retention_days: Number(retentionInput) }), 'Retention procedure executed.')}>
                  Run Retention Purge
                </button>
              </div>
            </div>
          )}

          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Future Desktop Companion Devices (Consent-Gated)</h3>
            <div className="cc-row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              <input className="cc-input" style={{ width: 180 }} placeholder="Device name" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} />
              <select className="cc-input" style={{ width: 'auto' }} value={osPlatform} onChange={(e) => setOsPlatform(e.target.value)}>
                <option value="WINDOWS">Windows</option>
                <option value="MACOS">macOS</option>
              </select>
              <select className="cc-input" style={{ width: 'auto' }} value={ownershipType} onChange={(e) => setOwnershipType(e.target.value)}>
                <option value="COMPANY">Company-Owned</option>
                <option value="PERSONAL">Personal Computer</option>
              </select>
              <label className="cc-row" style={{ gap: 6 }}>
                <input type="checkbox" checked={consentAccepted} onChange={(e) => setConsentAccepted(e.target.checked)} />
                <span style={{ fontSize: '0.8rem' }}>I explicitly consent</span>
              </label>
              <button
                type="button"
                className="cc-btn cc-btn-secondary cc-btn-sm"
                onClick={() => handleAction(() => pairCompanionDevice({ device_name: deviceName, os_platform: osPlatform, ownership_type: ownershipType, consent_accepted: consentAccepted }), 'Companion device paired.')}
              >
                Register Device
              </button>
            </div>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Device</th>
                  <th>OS</th>
                  <th>Ownership</th>
                  <th>Status</th>
                  <th>Revoke</th>
                </tr>
              </thead>
              <tbody>
                {myData.companionDevices.map((d) => (
                  <tr key={d.device_id}>
                    <td>{d.device_name}</td>
                    <td>{d.os_platform}</td>
                    <td>{d.ownership_type}</td>
                    <td>{d.status}</td>
                    <td>
                      {d.status === 'ACTIVE' && (
                        <button type="button" className="cc-btn cc-btn-danger cc-btn-sm" onClick={() => handleAction(() => revokeCompanionDevice(d.device_id, { reason: 'Revoked by employee' }), 'Device revoked.')}>
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
