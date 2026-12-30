import { useCallback, useEffect, useState } from 'react';
import {
  cancelTransferRequest,
  createTransferRequest,
  decideTransferRequest,
  listDepartments,
  listStaff,
  listTransferRequests,
  recommendTransferRequest,
  waiveTransferManager,
} from '../api/platformApi';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, getApiError } from '../utils/format';

export default function DepartmentTransfersPage() {
  const { staff: me, hasPermission } = useAuth();
  const [transfers, setTransfers] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  // Initiate Transfer
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ staff_id: '', to_department_id: '', request_reason: '' });

  // Action Modals
  const [recModal, setRecModal] = useState(null);
  const [recForm, setRecForm] = useState({ decision: 'RECOMMEND', note: '' });
  const [ownerModal, setOwnerModal] = useState(null); // { mode: 'WAIVE' | 'DECIDE', xfer }
  const [ownerForm, setOwnerForm] = useState({ decision: 'APPROVE', note: '', actorPassword: '' });
  const [cancelModal, setCancelModal] = useState(null);
  const [cancelReason, setCancelReason] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [xRes, dRes, sRes] = await Promise.all([
        listTransferRequests({}),
        listDepartments({ include_inactive: false }),
        hasPermission('platform.staff.read') ? listStaff({}) : Promise.resolve({ data: { staff: [] } }),
      ]);
      setTransfers(xRes.data.transfers || []);
      setDepartments(dRes.data.departments || []);
      setStaffList(sRes.data.staff || []);
    } catch (err) {
      setError(getApiError(err, 'Unable to load interdepartmental transfers.'));
    } finally {
      setLoading(false);
    }
  }, [hasPermission]);

  useEffect(() => {
    let active = true;
    Promise.all([
      listTransferRequests({}),
      listDepartments({ include_inactive: false }),
      hasPermission('platform.staff.read') ? listStaff({}) : Promise.resolve({ data: { staff: [] } }),
    ])
      .then(([xRes, dRes, sRes]) => {
        if (!active) return;
        setTransfers(xRes.data.transfers || []);
        setDepartments(dRes.data.departments || []);
        setStaffList(sRes.data.staff || []);
        setError('');
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load interdepartmental transfers.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [hasPermission]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await createTransferRequest({
        staff_id: createForm.staff_id ? Number(createForm.staff_id) : null,
        to_department_id: Number(createForm.to_department_id),
        request_reason: createForm.request_reason.trim(),
      });
      setCreateOpen(false);
      setCreateForm({ staff_id: '', to_department_id: '', request_reason: '' });
      setBanner('Transfer request submitted to Source Department Manager.');
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to submit transfer request.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRecommend = async (e) => {
    e.preventDefault();
    if (!recModal) return;
    setBusy(true);
    setError('');
    try {
      await recommendTransferRequest(recModal.department_transfer_id, recForm);
      setRecModal(null);
      setBanner('Manager recommendation recorded.');
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to submit recommendation.'));
    } finally {
      setBusy(false);
    }
  };

  const handleOwnerAction = async (e) => {
    e.preventDefault();
    if (!ownerModal) return;
    setBusy(true);
    setError('');
    try {
      if (ownerModal.mode === 'WAIVE') {
        await waiveTransferManager(ownerModal.xfer.department_transfer_id, {
          reason: ownerForm.note.trim(),
          actorPassword: ownerForm.actorPassword,
        });
        setBanner('Missing manager step waived by Platform Owner.');
      } else {
        await decideTransferRequest(ownerModal.xfer.department_transfer_id, {
          decision: ownerForm.decision,
          note: ownerForm.note.trim(),
          actorPassword: ownerForm.actorPassword,
        });
        setBanner(`Transfer ${ownerForm.decision === 'APPROVE' ? 'approved' : 'rejected'}.`);
      }
      setOwnerModal(null);
      setOwnerForm({ decision: 'APPROVE', note: '', actorPassword: '' });
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to complete owner decision.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async (e) => {
    e.preventDefault();
    if (!cancelModal) return;
    setBusy(true);
    setError('');
    try {
      await cancelTransferRequest(cancelModal.department_transfer_id, { reason: cancelReason.trim() });
      setCancelModal(null);
      setCancelReason('');
      setBanner('Transfer request cancelled and audited.');
      await loadAll();
    } catch (err) {
      setError(getApiError(err, 'Unable to cancel transfer request.'));
    } finally {
      setBusy(false);
    }
  };

  const isOwner = me?.role_key === 'PLATFORM_OWNER';
  const canSelfTransfer = !isOwner && Boolean(me?.department_id);

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Interdepartmental Staff Transfers</h1>
          <p className="cc-muted">
            Employee/Manager/Owner-initiated transfers requiring both department manager recommendations and final Platform Owner approval.
          </p>
        </div>
        {(isOwner || me?.managed_department_id || canSelfTransfer) && (
          <button
            type="button"
            className="cc-btn"
            onClick={() => {
              setCreateForm({
                staff_id: isOwner ? '' : String(me?.staff_id || ''),
                to_department_id: '',
                request_reason: '',
              });
              setCreateOpen(true);
            }}
          >
            + Request Transfer
          </button>
        )}
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {banner && <div className="cc-alert cc-alert-success">{banner}</div>}

      <div className="cc-panel">
        {loading ? (
          <div className="cc-empty">Loading transfer requests...</div>
        ) : transfers.length === 0 ? (
          <div className="cc-empty">No interdepartmental transfer requests found.</div>
        ) : (
          <div className="cc-table-wrap">
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Route</th>
                  <th>Manager Recommendations</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {transfers.map((x) => {
                  const isPending = x.status.startsWith('PENDING_');
                  const canRecSource =
                    x.status === 'PENDING_SOURCE_MANAGER' &&
                    Number(x.current_from_manager_staff_id) === Number(me?.staff_id) &&
                    Number(x.staff_id) !== Number(me?.staff_id);
                  const canRecTarget =
                    x.status === 'PENDING_TARGET_MANAGER' &&
                    Number(x.current_to_manager_staff_id) === Number(me?.staff_id) &&
                    Number(x.staff_id) !== Number(me?.staff_id);
                  const canWaive =
                    isOwner &&
                    ((x.status === 'PENDING_SOURCE_MANAGER' && !x.current_from_manager_staff_id) ||
                      (x.status === 'PENDING_TARGET_MANAGER' && !x.current_to_manager_staff_id));
                  const canCancel =
                    isPending &&
                    (isOwner || Number(x.requested_by_staff_id) === Number(me?.staff_id) || Number(x.staff_id) === Number(me?.staff_id));

                  return (
                    <tr key={x.department_transfer_id}>
                      <td>
                        <strong>{x.staff_name}</strong> <span className="cc-muted">({x.staff_code})</span>
                        <div className="cc-muted">By {x.requested_by_name} · {formatDateTime(x.created_at)}</div>
                        {x.has_active_leadership && isPending && (
                          <div className="cc-pill cc-pill-warning" style={{ marginTop: 4 }}>
                            Leadership Handoff Required Before Approval
                          </div>
                        )}
                      </td>
                      <td>
                        {x.from_department_name} → <strong>{x.to_department_name}</strong>
                        <div className="cc-muted">{x.request_reason}</div>
                      </td>
                      <td>
                        <div>Source: {x.source_manager_decision || 'PENDING'}</div>
                        <div>Target: {x.target_manager_decision || 'PENDING'}</div>
                      </td>
                      <td><StatusPill value={x.status} /></td>
                      <td>
                        <div className="cc-row">
                          {(canRecSource || canRecTarget) && (
                            <button
                              type="button"
                              className="cc-btn cc-btn-sm"
                              onClick={() => {
                                setRecModal(x);
                                setRecForm({ decision: 'RECOMMEND', note: '' });
                              }}
                            >
                              Recommend / Object
                            </button>
                          )}
                          {canWaive && (
                            <button
                              type="button"
                              className="cc-btn cc-btn-secondary cc-btn-sm"
                              onClick={() => {
                                setOwnerModal({ mode: 'WAIVE', xfer: x });
                                setOwnerForm({ decision: 'APPROVE', note: '', actorPassword: '' });
                              }}
                            >
                              Waive Missing Manager
                            </button>
                          )}
                          {isOwner && x.status === 'PENDING_OWNER_APPROVAL' && (
                            <button
                              type="button"
                              className="cc-btn cc-btn-sm"
                              onClick={() => {
                                setOwnerModal({ mode: 'DECIDE', xfer: x });
                                setOwnerForm({ decision: 'APPROVE', note: '', actorPassword: '' });
                              }}
                            >
                              Final Decision
                            </button>
                          )}
                          {canCancel && (
                            <button
                              type="button"
                              className="cc-btn cc-btn-danger cc-btn-sm"
                              onClick={() => {
                                setCancelModal(x);
                                setCancelReason('');
                              }}
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {createOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Request Transfer">
          <form className="cc-modal cc-form" onSubmit={handleCreate}>
            <h3>Initiate Interdepartmental Transfer</h3>
            {(isOwner || me?.managed_department_id) && staffList.length > 0 && (
              <div className="cc-field">
                <label>Employee</label>
                <select className="cc-select" value={createForm.staff_id} onChange={(e) => setCreateForm({ ...createForm, staff_id: e.target.value })} required>
                  <option value="">Select employee...</option>
                  {staffList.filter((s) => s.status === 'ACTIVE' && s.role_key !== 'PLATFORM_OWNER' && s.department_id).map((s) => (
                    <option key={s.staff_id} value={String(s.staff_id)}>
                      {s.name} ({s.department_name})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="cc-field">
              <label>Target Department</label>
              <select className="cc-select" value={createForm.to_department_id} onChange={(e) => setCreateForm({ ...createForm, to_department_id: e.target.value })} required>
                <option value="">Select target department...</option>
                {departments.map((d) => (
                  <option key={d.department_id} value={String(d.department_id)}>{d.name} ({d.department_code})</option>
                ))}
              </select>
            </div>
            <div className="cc-field">
              <label>Transfer Reason (5-500 chars)</label>
              <textarea className="cc-textarea" minLength={5} maxLength={500} value={createForm.request_reason} onChange={(e) => setCreateForm({ ...createForm, request_reason: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setCreateOpen(false)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Submit Request</button>
            </div>
          </form>
        </div>
      )}

      {recModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Manager Recommendation">
          <form className="cc-modal cc-form" onSubmit={handleRecommend}>
            <h3>Manager Recommendation — {recModal.staff_name}</h3>
            <div className="cc-field">
              <label>Decision</label>
              <select className="cc-select" value={recForm.decision} onChange={(e) => setRecForm({ ...recForm, decision: e.target.value })}>
                <option value="RECOMMEND">RECOMMEND</option>
                <option value="OBJECT">OBJECT (Advances to Owner with Objection)</option>
              </select>
            </div>
            <div className="cc-field">
              <label>Recommendation Note (5-500 chars)</label>
              <textarea className="cc-textarea" minLength={5} maxLength={500} value={recForm.note} onChange={(e) => setRecForm({ ...recForm, note: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setRecModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Submit Recommendation</button>
            </div>
          </form>
        </div>
      )}

      {ownerModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Owner Transfer Decision">
          <form className="cc-modal cc-form" onSubmit={handleOwnerAction}>
            <h3>
              {ownerModal.mode === 'WAIVE'
                ? 'Waive Missing Manager Recommendation'
                : `Final Owner Decision — ${ownerModal.xfer.staff_name}`}
            </h3>
            {ownerModal.mode === 'DECIDE' && ownerModal.xfer.has_active_leadership && (
              <div className="cc-alert cc-alert-warning">
                Leadership Handoff Required: Clear or replace this employee’s Manager/Team Lead appointment before approving.
              </div>
            )}
            {ownerModal.mode === 'DECIDE' &&
              (ownerModal.xfer.source_manager_decision === 'OBJECT' || ownerModal.xfer.target_manager_decision === 'OBJECT') && (
                <div className="cc-alert cc-alert-warning">
                  One or both managers objected. Approving requires an override explanation (min 10 chars).
                </div>
              )}
            {ownerModal.mode === 'DECIDE' && (
              <div className="cc-field">
                <label>Decision</label>
                <select className="cc-select" value={ownerForm.decision} onChange={(e) => setOwnerForm({ ...ownerForm, decision: e.target.value })}>
                  <option value="APPROVE">APPROVE</option>
                  <option value="REJECT">REJECT</option>
                </select>
              </div>
            )}
            <div className="cc-field">
              <label>{ownerModal.mode === 'WAIVE' ? 'Waiver Reason (min 10 chars)' : 'Owner Note / Override Explanation'}</label>
              <textarea className="cc-textarea" minLength={5} maxLength={500} value={ownerForm.note} onChange={(e) => setOwnerForm({ ...ownerForm, note: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Your Owner Password</label>
              <input className="cc-input" type="password" value={ownerForm.actorPassword} onChange={(e) => setOwnerForm({ ...ownerForm, actorPassword: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setOwnerModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Confirm</button>
            </div>
          </form>
        </div>
      )}

      {cancelModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Cancel Transfer">
          <form className="cc-modal cc-form" onSubmit={handleCancel}>
            <h3>Cancel Transfer Request</h3>
            <div className="cc-field">
              <label>Cancellation Reason (5-250 chars)</label>
              <textarea className="cc-textarea" minLength={5} maxLength={250} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setCancelModal(null)}>Back</button>
              <button type="submit" className="cc-btn cc-btn-danger" disabled={busy}>Cancel Transfer</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
