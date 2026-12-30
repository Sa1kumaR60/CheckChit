import { useCallback, useEffect, useState } from 'react';
import {
  closeExitChecklist,
  createEmergencySuspension,
  getDepartmentDetail,
  listExitChecklists,
  listSeparations,
  listStaff,
  listSuspensions,
  ownerDecideSeparation,
  reviewEmergencySuspension,
  submitResignation,
  submitTerminationRecommendation,
  updateExitItem,
  withdrawSeparation,
} from '../api/platformApi';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, getApiError } from '../utils/format';

export default function StaffLifecyclePage() {
  const { staff: me, hasPermission } = useAuth();
  const isOwner = me?.role_key === 'PLATFORM_OWNER';
  const canSuspend = hasPermission('platform.staff.suspend.temporary');
  const canTerm = hasPermission('platform.staff.terminate.recommend');
  const canApprove = hasPermission('platform.staff.lifecycle.approve');
  const canEditExitItems = canApprove || hasPermission('platform.recruitment.hiring.manage');

  const [tab, setTab] = useState('SUSPENSIONS'); // SUSPENSIONS | SEPARATIONS | EXITS
  const [suspensions, setSuspensions] = useState([]);
  const [separations, setSeparations] = useState([]);
  const [exits, setExits] = useState([]);
  const [staffOptions, setStaffOptions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  // Modals
  const [suspModal, setSuspModal] = useState(false);
  const [suspForm, setSuspForm] = useState({ staff_id: '', incident_category: 'POLICY_BREACH', justification: '' });

  const [revSuspModal, setRevSuspModal] = useState(null);
  const [revSuspForm, setRevSuspForm] = useState({ decision: 'CONFIRM', note: '', actorPassword: '' });

  const [resignModal, setResignModal] = useState(false);
  const [resignForm, setResignForm] = useState({ notice_period_days: 30, requested_last_working_date: '2027-01-31', reason: '' });

  const [termModal, setTermModal] = useState(false);
  const [termForm, setTermForm] = useState({
    staff_id: '',
    requested_last_working_date: '2027-01-15',
    reason: '',
    evidence_summary: '',
    recommend_immediate_suspension: false,
  });

  const [sepDecideModal, setSepDecideModal] = useState(null);
  const [sepDecideForm, setSepDecideForm] = useState({ decision: 'APPROVE', note: '', actorPassword: '' });

  const [closeExitModal, setCloseExitModal] = useState(null);
  const [closeExitForm, setCloseExitForm] = useState({ closure_note: '', actorPassword: '' });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [suspRes, sepRes, exitRes, staffRes] = await Promise.all([
        listSuspensions(),
        listSeparations(),
        listExitChecklists(),
        hasPermission('platform.staff.read')
          ? listStaff({ status: 'ACTIVE' }).catch(() => ({ data: { staff: [] } }))
          : me?.managed_department_id
          ? getDepartmentDetail(me.managed_department_id)
              .then((r) => ({ data: { staff: (r.data?.members || []).filter((m) => m.status === 'ACTIVE') } }))
              .catch(() => ({ data: { staff: [] } }))
          : Promise.resolve({ data: { staff: [] } }),
      ]);
      setSuspensions(suspRes.data.suspensions || []);
      setSeparations(sepRes.data.separations || []);
      setExits(exitRes.data.exits || []);
      const activeNonOwner = (staffRes.data.staff || []).filter(
        (s) => s.role_key !== 'PLATFORM_OWNER' && Number(s.staff_id) !== Number(me?.staff_id)
      );
      setStaffOptions(activeNonOwner);
    } catch (err) {
      setError(getApiError(err, 'Unable to load staff lifecycle workspace.'));
    } finally {
      setLoading(false);
    }
  }, [hasPermission, me]);

  useEffect(() => {
    Promise.resolve().then(() => loadAll());
  }, [loadAll]);

  const handleCreateSuspension = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await createEmergencySuspension({
        staff_id: Number(suspForm.staff_id),
        incident_category: suspForm.incident_category,
        justification: suspForm.justification.trim(),
      });
      setSuspModal(false);
      setSuspForm({ staff_id: '', incident_category: 'POLICY_BREACH', justification: '' });
      setBanner(
        `Emergency suspension ${res.data.suspension_code} active. Sessions revoked, ${res.data.reassigned_reviews_count} review(s) handed over, Owner 24h review queued.`
      );
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to execute emergency suspension.'));
    } finally {
      setBusy(false);
    }
  };

  const handleReviewSuspension = async (e) => {
    e.preventDefault();
    if (!revSuspModal) return;
    setBusy(true);
    setError('');
    try {
      const res = await reviewEmergencySuspension(revSuspModal.suspension_id, {
        decision: revSuspForm.decision,
        note: revSuspForm.note.trim(),
        actorPassword: revSuspForm.actorPassword,
      });
      setRevSuspModal(null);
      setBanner(`Suspension ${revSuspModal.suspension_code} marked ${res.data.status}.`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to complete suspension review.'));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitResignation = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await submitResignation({
        notice_period_days: Number(resignForm.notice_period_days),
        requested_last_working_date: resignForm.requested_last_working_date,
        reason: resignForm.reason.trim(),
      });
      setResignModal(false);
      setTab('SEPARATIONS');
      setBanner(`Resignation ${res.data.separation_code} submitted for Owner approval.`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to submit resignation.'));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitTermination = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await submitTerminationRecommendation({
        staff_id: Number(termForm.staff_id),
        requested_last_working_date: termForm.requested_last_working_date,
        reason: termForm.reason.trim(),
        evidence_summary: termForm.evidence_summary.trim(),
        recommend_immediate_suspension: termForm.recommend_immediate_suspension,
      });
      setTermModal(false);
      setTab('SEPARATIONS');
      setBanner(`Termination recommendation ${res.data.separation_code} submitted for Owner approval.`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to submit termination recommendation.'));
    } finally {
      setBusy(false);
    }
  };

  const handleWithdrawSeparation = async (separationId) => {
    const reason = window.prompt('Withdrawal reason (min 5 chars):');
    if (!reason || reason.trim().length < 5) return;
    setBusy(true);
    try {
      await withdrawSeparation(separationId, { reason: reason.trim() });
      setBanner('Separation request withdrawn.');
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to withdraw separation request.'));
    } finally {
      setBusy(false);
    }
  };

  const handleOwnerDecideSeparation = async (e) => {
    e.preventDefault();
    if (!sepDecideModal) return;
    setBusy(true);
    setError('');
    try {
      const res = await ownerDecideSeparation(sepDecideModal.separation_request_id, {
        decision: sepDecideForm.decision,
        note: sepDecideForm.note.trim(),
        actorPassword: sepDecideForm.actorPassword,
      });
      setSepDecideModal(null);
      setBanner(
        res.data.exit_id
          ? `Separation ${sepDecideModal.separation_code} approved and 6-category Exit Checklist opened.`
          : `Separation ${sepDecideModal.separation_code} marked ${res.data.status}.`
      );
      if (res.data.exit_id) setTab('EXITS');
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to record Owner separation decision.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteExitItem = async (exitId, item, status) => {
    const note = window.prompt(`${status === 'WAIVED_BY_OWNER' ? 'Owner waiver justification (min 10 chars)' : 'Completion note (min 3 chars)'}:`);
    if (!note) return;
    setBusy(true);
    setError('');
    try {
      await updateExitItem(exitId, item.exit_item_id, { status, note: note.trim() });
      setBanner(`Exit checklist item ${item.item_key} updated.`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to update checklist item.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCloseExit = async (e) => {
    e.preventDefault();
    if (!closeExitModal) return;
    setBusy(true);
    setError('');
    try {
      await closeExitChecklist(closeExitModal.exit_id, {
        closure_note: closeExitForm.closure_note.trim(),
        actorPassword: closeExitForm.actorPassword,
      });
      setCloseExitModal(null);
      setBanner(`Employee exit ${closeExitModal.exit_code} closed cleanly; account deactivated and sessions revoked.`);
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to close employee exit.'));
    } finally {
      setBusy(false);
    }
  };

  const pendingReviews = suspensions.filter((s) => s.status === 'PENDING_OWNER_REVIEW');
  const overdueReviews = pendingReviews.filter((s) => s.is_overdue);

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Staff Suspensions, Separations & Exits</h1>
          <p className="cc-muted">
            Manager emergency temporary suspensions (24h Owner SLA), resignations, termination recommendations, and 6-category exit closures.
          </p>
        </div>
        <div className="cc-row">
          {!isOwner && (
            <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setResignModal(true)}>
              Submit Resignation
            </button>
          )}
          {canSuspend && (
            <button type="button" className="cc-btn cc-btn-danger" onClick={() => setSuspModal(true)}>
              Emergency Suspend
            </button>
          )}
          {canTerm && (
            <button type="button" className="cc-btn" onClick={() => setTermModal(true)}>
              Recommend Termination
            </button>
          )}
        </div>
      </div>

      {isOwner && overdueReviews.length > 0 && (
        <div className="cc-alert cc-alert-error">
          <strong>URGENT OVERDUE SUSPENSION REVIEW ({overdueReviews.length}):</strong> One or more emergency temporary suspensions have exceeded the 24-hour Owner SLA!
        </div>
      )}
      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {banner && <div className="cc-alert cc-alert-success">{banner}</div>}

      <div className="cc-tabs">
        <button type="button" className={`cc-tab ${tab === 'SUSPENSIONS' ? 'active' : ''}`} onClick={() => setTab('SUSPENSIONS')}>
          Suspensions ({suspensions.length})
        </button>
        <button type="button" className={`cc-tab ${tab === 'SEPARATIONS' ? 'active' : ''}`} onClick={() => setTab('SEPARATIONS')}>
          Resignations & Terminations ({separations.length})
        </button>
        <button type="button" className={`cc-tab ${tab === 'EXITS' ? 'active' : ''}`} onClick={() => setTab('EXITS')}>
          Exit Checklists ({exits.length})
        </button>
      </div>

      {loading ? (
        <div className="cc-empty">Loading staff lifecycle data...</div>
      ) : tab === 'SUSPENSIONS' ? (
        <div className="cc-panel">
          <h3>Emergency Temporary Suspensions & Owner Review Queue</h3>
          <div className="cc-table-wrap">
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Incident</th>
                  <th>Owner SLA</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {suspensions.map((s) => (
                  <tr key={s.suspension_id}>
                    <td>
                      <strong>{s.staff_name}</strong> ({s.staff_code})
                      <div className="cc-muted">{s.department_name} · By {s.suspended_by_name}</div>
                      <div className="cc-muted">Open Assigned Tasks: {s.open_assigned_tasks_count}</div>
                    </td>
                    <td>
                      <strong>{s.incident_category}</strong>
                      <div className="cc-muted">{s.justification}</div>
                    </td>
                    <td>
                      {s.status === 'PENDING_OWNER_REVIEW' ? (
                        s.is_overdue ? (
                          <span className="cc-pill cc-pill-danger">OVERDUE SLA</span>
                        ) : (
                          <span>Due {formatDateTime(s.review_due_at)}</span>
                        )
                      ) : (
                        formatDateTime(s.owner_reviewed_at)
                      )}
                    </td>
                    <td><StatusPill value={s.status} /></td>
                    <td>
                      {canApprove && s.status === 'PENDING_OWNER_REVIEW' && (
                        <button
                          type="button"
                          className="cc-btn cc-btn-sm"
                          onClick={() => {
                            setRevSuspForm({ decision: 'CONFIRM', note: '', actorPassword: '' });
                            setRevSuspModal(s);
                          }}
                        >
                          Owner Review
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'SEPARATIONS' ? (
        <div className="cc-panel">
          <h3>Resignation & Termination Requests</h3>
          <div className="cc-table-wrap">
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Employee & Type</th>
                  <th>Reason & Dates</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {separations.map((sr) => (
                  <tr key={sr.separation_request_id}>
                    <td>
                      <strong>{sr.staff_name}</strong> ({sr.staff_code})
                      <div className="cc-muted">{sr.separation_type} · {sr.separation_code} · {sr.department_name}</div>
                    </td>
                    <td>
                      <div>{sr.reason}</div>
                      <div className="cc-muted">Requested LWD: {String(sr.requested_last_working_date).slice(0, 10)}</div>
                    </td>
                    <td><StatusPill value={sr.status} /></td>
                    <td>
                      <div className="cc-row">
                        {canApprove && ['SUBMITTED', 'PENDING_OWNER_APPROVAL'].includes(sr.status) && (
                          <button
                            type="button"
                            className="cc-btn cc-btn-sm"
                            onClick={() => {
                              setSepDecideForm({ decision: 'APPROVE', note: '', actorPassword: '' });
                              setSepDecideModal(sr);
                            }}
                          >
                            Owner Decision
                          </button>
                        )}
                        {(isOwner || Number(sr.initiated_by_staff_id) === Number(me?.staff_id)) &&
                          ['SUBMITTED', 'PENDING_OWNER_APPROVAL'].includes(sr.status) && (
                            <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleWithdrawSeparation(sr.separation_request_id)}>
                              Withdraw
                            </button>
                          )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="cc-form">
          {exits.length === 0 ? (
            <div className="cc-empty">No active or historical employee exit checklists found.</div>
          ) : (
            exits.map((ex) => (
              <div key={ex.exit_id} className="cc-panel">
                <div className="cc-header-row">
                  <div>
                    <h3>{ex.staff_name} ({ex.staff_code}) — {ex.exit_code}</h3>
                    <div className="cc-muted">{ex.department_name} · {ex.separation_type} ({ex.separation_code})</div>
                  </div>
                  <div className="cc-row">
                    <StatusPill value={ex.status} />
                    {canApprove && ex.status !== 'CLOSED' && (
                      <button
                        type="button"
                        className="cc-btn cc-btn-danger cc-btn-sm"
                        onClick={() => {
                          setCloseExitForm({ closure_note: '', actorPassword: '' });
                          setCloseExitModal(ex);
                        }}
                      >
                        Final Owner Closure
                      </button>
                    )}
                  </div>
                </div>
                {ex.hardBlockers && (
                  <div className="cc-alert cc-alert-info" style={{ marginTop: 8 }}>
                    Hard Checks: Manager Appts ({ex.hardBlockers.active_manager_appointments}) · Team Lead Appts ({ex.hardBlockers.active_team_lead_appointments}) · Open Tasks ({ex.hardBlockers.open_assigned_tasks}) · Pending Reviews ({ex.hardBlockers.pending_review_assignments}) · Open Escalations ({ex.hardBlockers.open_escalations})
                  </div>
                )}
                <div className="cc-table-wrap" style={{ marginTop: 8 }}>
                  <table className="cc-table">
                    <thead>
                      <tr>
                        <th>Checklist Item</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ex.items.map((it) => (
                        <tr key={it.exit_item_id}>
                          <td>
                            <strong>{it.title}</strong> <span className="cc-muted">({it.item_key})</span>
                            {it.completion_note && <div className="cc-muted">{it.completion_note}</div>}
                          </td>
                          <td><StatusPill value={it.status} /></td>
                          <td>
                            {ex.status !== 'CLOSED' && it.status === 'PENDING' && canEditExitItems && (
                              <div className="cc-row">
                                <button type="button" className="cc-btn cc-btn-sm" onClick={() => handleCompleteExitItem(ex.exit_id, it, 'COMPLETED')}>
                                  Complete
                                </button>
                                {isOwner && (
                                  <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleCompleteExitItem(ex.exit_id, it, 'WAIVED_BY_OWNER')}>
                                    Waive
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {suspModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Emergency Suspension">
          <form className="cc-modal cc-form" onSubmit={handleCreateSuspension}>
            <h3>Emergency Temporary Access Suspension</h3>
            <div className="cc-field">
              <label>Employee</label>
              <select className="cc-select" value={suspForm.staff_id} onChange={(e) => setSuspForm({ ...suspForm, staff_id: e.target.value })} required>
                <option value="">Select active employee...</option>
                {staffOptions.map((s) => (
                  <option key={s.staff_id} value={String(s.staff_id)}>{s.name} ({s.staff_code}) · {s.department_name || 'Unassigned'}</option>
                ))}
              </select>
            </div>
            <div className="cc-field">
              <label>Incident Category</label>
              <select className="cc-select" value={suspForm.incident_category} onChange={(e) => setSuspForm({ ...suspForm, incident_category: e.target.value })}>
                <option value="SECURITY_INCIDENT">SECURITY_INCIDENT</option>
                <option value="POLICY_BREACH">POLICY_BREACH</option>
                <option value="MISCONDUCT">MISCONDUCT</option>
                <option value="COMPLIANCE_HOLD">COMPLIANCE_HOLD</option>
              </select>
            </div>
            <div className="cc-field">
              <label>Mandatory Justification (min 15 chars)</label>
              <textarea className="cc-textarea" minLength={15} value={suspForm.justification} onChange={(e) => setSuspForm({ ...suspForm, justification: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setSuspModal(false)}>Cancel</button>
              <button type="submit" className="cc-btn cc-btn-danger" disabled={busy}>Suspend Immediately</button>
            </div>
          </form>
        </div>
      )}

      {revSuspModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Owner Suspension Review">
          <form className="cc-modal cc-form" onSubmit={handleReviewSuspension}>
            <h3>Owner Suspension Review — {revSuspModal.staff_name}</h3>
            <div className="cc-field">
              <label>Decision</label>
              <select className="cc-select" value={revSuspForm.decision} onChange={(e) => setRevSuspForm({ ...revSuspForm, decision: e.target.value })}>
                <option value="CONFIRM">CONFIRM (Keep Suspended)</option>
                <option value="LIFT">LIFT (Restore Active Access)</option>
                <option value="ESCALATE_TO_TERMINATION">ESCALATE_TO_TERMINATION (Open Exit Checklist)</option>
              </select>
            </div>
            <div className="cc-field">
              <label>Owner Review Note (min 5 chars)</label>
              <textarea className="cc-textarea" minLength={5} value={revSuspForm.note} onChange={(e) => setRevSuspForm({ ...revSuspForm, note: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Your Owner Password</label>
              <input className="cc-input" type="password" value={revSuspForm.actorPassword} onChange={(e) => setRevSuspForm({ ...revSuspForm, actorPassword: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setRevSuspModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Confirm Review</button>
            </div>
          </form>
        </div>
      )}

      {resignModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Submit Resignation">
          <form className="cc-modal cc-form" onSubmit={handleSubmitResignation}>
            <h3>Submit Employee Resignation</h3>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Notice Period (Days)</label>
                <input className="cc-input" type="number" min={0} max={365} value={resignForm.notice_period_days} onChange={(e) => setResignForm({ ...resignForm, notice_period_days: e.target.value })} required />
              </div>
              <div className="cc-field">
                <label>Requested Last Working Date</label>
                <input className="cc-input" type="date" value={resignForm.requested_last_working_date} onChange={(e) => setResignForm({ ...resignForm, requested_last_working_date: e.target.value })} required />
              </div>
            </div>
            <div className="cc-field">
              <label>Reason (min 10 chars)</label>
              <textarea className="cc-textarea" minLength={10} value={resignForm.reason} onChange={(e) => setResignForm({ ...resignForm, reason: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setResignModal(false)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Submit Resignation</button>
            </div>
          </form>
        </div>
      )}

      {termModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Recommend Termination">
          <form className="cc-modal cc-form" onSubmit={handleSubmitTermination}>
            <h3>Manager Termination Recommendation</h3>
            <div className="cc-field">
              <label>Employee</label>
              <select className="cc-select" value={termForm.staff_id} onChange={(e) => setTermForm({ ...termForm, staff_id: e.target.value })} required>
                <option value="">Select employee...</option>
                {staffOptions.map((s) => (
                  <option key={s.staff_id} value={String(s.staff_id)}>{s.name} ({s.staff_code}) · {s.department_name || 'Unassigned'}</option>
                ))}
              </select>
            </div>
            <div className="cc-field">
              <label>Recommended Last Working Date</label>
              <input className="cc-input" type="date" value={termForm.requested_last_working_date} onChange={(e) => setTermForm({ ...termForm, requested_last_working_date: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Reason (min 10 chars)</label>
              <textarea className="cc-textarea" minLength={10} value={termForm.reason} onChange={(e) => setTermForm({ ...termForm, reason: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Evidence Summary (min 10 chars)</label>
              <textarea className="cc-textarea" minLength={10} value={termForm.evidence_summary} onChange={(e) => setTermForm({ ...termForm, evidence_summary: e.target.value })} required />
            </div>
            <label className="cc-row" style={{ gap: 8 }}>
              <input type="checkbox" checked={termForm.recommend_immediate_suspension} onChange={(e) => setTermForm({ ...termForm, recommend_immediate_suspension: e.target.checked })} />
              Execute immediate temporary suspension pending Owner review
            </label>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setTermModal(false)}>Cancel</button>
              <button type="submit" className="cc-btn cc-btn-danger" disabled={busy}>Submit Recommendation</button>
            </div>
          </form>
        </div>
      )}

      {sepDecideModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Owner Separation Decision">
          <form className="cc-modal cc-form" onSubmit={handleOwnerDecideSeparation}>
            <h3>Owner Decision — {sepDecideModal.separation_code}</h3>
            <div className="cc-field">
              <label>Decision</label>
              <select className="cc-select" value={sepDecideForm.decision} onChange={(e) => setSepDecideForm({ ...sepDecideForm, decision: e.target.value })}>
                <option value="APPROVE">APPROVE (Creates 6-Category Exit Checklist)</option>
                <option value="REJECT">REJECT</option>
              </select>
            </div>
            <div className="cc-field">
              <label>Owner Note (min 5 chars)</label>
              <textarea className="cc-textarea" minLength={5} value={sepDecideForm.note} onChange={(e) => setSepDecideForm({ ...sepDecideForm, note: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Your Owner Password</label>
              <input className="cc-input" type="password" value={sepDecideForm.actorPassword} onChange={(e) => setSepDecideForm({ ...sepDecideForm, actorPassword: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setSepDecideModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Confirm Decision</button>
            </div>
          </form>
        </div>
      )}

      {closeExitModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Close Employee Exit">
          <form className="cc-modal cc-form" onSubmit={handleCloseExit}>
            <h3>Final Owner Exit Closure — {closeExitModal.exit_code}</h3>
            <div className="cc-alert cc-alert-warning">
              Deactivates account permanently while preserving all task, assignment, and audit history.
            </div>
            <div className="cc-field">
              <label>Closure Note (min 10 chars)</label>
              <textarea className="cc-textarea" minLength={10} value={closeExitForm.closure_note} onChange={(e) => setCloseExitForm({ ...closeExitForm, closure_note: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Your Owner Password</label>
              <input className="cc-input" type="password" value={closeExitForm.actorPassword} onChange={(e) => setCloseExitForm({ ...closeExitForm, actorPassword: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setCloseExitModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn cc-btn-danger" disabled={busy}>Close Exit & Deactivate</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
