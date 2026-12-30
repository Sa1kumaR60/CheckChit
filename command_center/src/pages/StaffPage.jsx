import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  authorizeStaffMfaEnrollment,
  createStaff,
  getRolesPermissions,
  getStaffDetail,
  listDepartments,
  listStaff,
  resetStaffMfa,
  revokeStaffSessions,
  updateStaff,
  updateStaffPermissions,
} from '../api/platformApi';
import PermissionGate from '../components/PermissionGate';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, getApiError } from '../utils/format';

export default function StaffPage() {
  const { staff: me, hasPermission } = useAuth();
  const [rolesMeta, setRolesMeta] = useState({ roles: [], permissions: [], rolePermissionMap: {} });
  const [departments, setDepartments] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [q, setQ] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Create Staff Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    email: '',
    phone: '',
    roleKey: 'SUPPORT_AGENT',
    departmentId: '',
    employmentType: 'FULL_TIME',
    exceptionJustification: '',
    initialPassword: '',
    actorPassword: '',
  });

  // Update Role/Status Modal
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState({ roleKey: '', status: 'ACTIVE', reason: '' });

  // Authorize Enrollment / Reset MFA Modal
  const [mfaModal, setMfaModal] = useState(null); // { mode: 'AUTHORIZE' | 'RESET', staffId, name }
  const [mfaPassword, setMfaPassword] = useState('');
  const [mfaReason, setMfaReason] = useState('');
  const [issuedEnrollToken, setIssuedEnrollToken] = useState(null);

  // Permission Overrides Matrix Modal
  const [permOpen, setPermOpen] = useState(false);
  const [overrideDraft, setOverrideDraft] = useState({});
  const [permPassword, setPermPassword] = useState('');
  const [permReason, setPermReason] = useState('');

  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [metaRes, listRes] = await Promise.all([
        getRolesPermissions(),
        listStaff({
          q: q.trim() || undefined,
          role_key: roleFilter || undefined,
          status: statusFilter || undefined,
        }),
      ]);
      setRolesMeta(metaRes.data);
      setStaffList(listRes.data.staff || []);
    } catch (err) {
      setError(getApiError(err, 'Unable to load platform staff directory.'));
    } finally {
      setLoading(false);
    }
  }, [q, roleFilter, statusFilter]);

  useEffect(() => {
    let active = true;
    Promise.all([
      getRolesPermissions(),
      listStaff({
        q: q.trim() || undefined,
        role_key: roleFilter || undefined,
        status: statusFilter || undefined,
      }),
      listDepartments({ include_inactive: false }).catch(() => ({ data: { departments: [] } })),
    ])
      .then(([metaRes, listRes, deptRes]) => {
        if (!active) return;
        const activeDepts = deptRes?.data?.departments || [];
        setRolesMeta(metaRes.data);
        setStaffList(listRes.data.staff || []);
        setDepartments(activeDepts);
        if (activeDepts.length > 0) {
          setCreateForm((prev) => (prev.departmentId ? prev : { ...prev, departmentId: String(activeDepts[0].department_id) }));
        }
        setError('');
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load platform staff directory.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [q, roleFilter, statusFilter]);

  const openDetail = async (staffId) => {
    setSelectedId(staffId);
    setDetailLoading(true);
    setError('');
    try {
      const res = await getStaffDetail(staffId);
      setDetail(res.data);
    } catch (err) {
      setError(getApiError(err, 'Unable to load staff detail.'));
    } finally {
      setDetailLoading(false);
    }
  };

  const assignableRoles = useMemo(
    () => (rolesMeta.roles || []).filter((r) => r.role_key !== 'PLATFORM_OWNER'),
    [rolesMeta.roles]
  );

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      const res = await createStaff(createForm);
      setCreateOpen(false);
      setCreateForm({
        name: '',
        email: '',
        phone: '',
        roleKey: assignableRoles[0]?.role_key || 'SUPPORT_AGENT',
        departmentId: departments[0]?.department_id ? String(departments[0].department_id) : '',
        employmentType: 'FULL_TIME',
        exceptionJustification: '',
        initialPassword: '',
        actorPassword: '',
      });
      setBanner(`Staff account ${res.data.staff.staff_code} created. Authorize an MFA enrollment token next.`);
      await loadData();
      await openDetail(res.data.staff.staff_id);
    } catch (err) {
      setError(getApiError(err, 'Unable to create platform staff member.'));
    } finally {
      setBusy(false);
    }
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    if (!selectedId) return;
    setBusy(true);
    setError('');
    try {
      await updateStaff(selectedId, {
        roleKey: editForm.roleKey,
        status: editForm.status,
        reason: editForm.reason.trim(),
      });
      setEditOpen(false);
      setBanner('Staff role and status updated.');
      await Promise.all([loadData(), openDetail(selectedId)]);
    } catch (err) {
      setError(getApiError(err, 'Unable to update staff account.'));
    } finally {
      setBusy(false);
    }
  };

  const handleMfaModalSubmit = async (e) => {
    e.preventDefault();
    if (!mfaModal) return;
    setBusy(true);
    setError('');
    try {
      if (mfaModal.mode === 'AUTHORIZE') {
        const res = await authorizeStaffMfaEnrollment(mfaModal.staffId, {
          password: mfaPassword,
          reason: mfaReason.trim(),
          expiresMinutes: 30,
        });
        setIssuedEnrollToken(res.data);
        setBanner(`Single-use MFA enrollment token issued for ${mfaModal.name}.`);
      } else {
        await resetStaffMfa(mfaModal.staffId, { password: mfaPassword, reason: mfaReason.trim() });
        setBanner(`MFA reset for ${mfaModal.name}; active sessions revoked.`);
      }
      setMfaModal(null);
      setMfaPassword('');
      setMfaReason('');
      await Promise.all([loadData(), openDetail(mfaModal.staffId)]);
    } catch (err) {
      setError(getApiError(err, 'Unable to complete MFA operation.'));
    } finally {
      setBusy(false);
    }
  };

  const openPermMatrix = () => {
    if (!detail?.staff) return;
    const map = {};
    for (const ov of detail.staff.overrides || []) {
      map[ov.permission_key] = ov.effect;
    }
    setOverrideDraft(map);
    setPermPassword('');
    setPermReason('');
    setPermOpen(true);
  };

  const handlePermSubmit = async (e) => {
    e.preventDefault();
    if (!detail?.staff) return;
    setBusy(true);
    setError('');
    try {
      const overrides = Object.entries(overrideDraft)
        .filter(([, eff]) => eff === 'ALLOW' || eff === 'DENY')
        .map(([permission_key, effect]) => ({ permission_key, effect }));
      await updateStaffPermissions(detail.staff.staff_id, {
        password: permPassword,
        reason: permReason.trim(),
        overrides,
      });
      setPermOpen(false);
      setBanner(`Permission overrides updated for ${detail.staff.name}. Sessions rotated.`);
      await Promise.all([loadData(), openDetail(detail.staff.staff_id)]);
    } catch (err) {
      setError(getApiError(err, 'Unable to update permission overrides.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeSessions = async (staffId) => {
    setError('');
    try {
      await revokeStaffSessions(staffId, { reason: 'REVOKED_FROM_STAFF_PANEL' });
      setBanner(`Active sessions revoked for staff #${staffId}.`);
      await Promise.all([loadData(), openDetail(staffId)]);
    } catch (err) {
      setError(getApiError(err, 'Unable to revoke staff sessions.'));
    }
  };

  const selected = detail?.staff;
  const isOwnerRow = selected?.role_key === 'PLATFORM_OWNER';
  const isSelf = selected?.staff_id === me?.staff_id;
  const roleDefaults = new Set(rolesMeta.rolePermissionMap?.[selected?.role_key] || []);

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Platform Staff & RBAC Governance</h1>
          <p className="cc-muted">
            Manage non-owner staff provisioning, role assignments, granular ALLOW/DENY overrides, MFA authorizations, and session revocation.
          </p>
        </div>
        <PermissionGate permission="platform.staff.manage">
          <button type="button" className="cc-btn" onClick={() => setCreateOpen(true)}>
            + Provision Staff Account
          </button>
        </PermissionGate>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {banner && <div className="cc-alert cc-alert-success">{banner}</div>}

      {issuedEnrollToken && (
        <div className="cc-panel">
          <div className="cc-header-row">
            <div>
              <h3>One-Time Staff MFA Enrollment Token ({issuedEnrollToken.email})</h3>
              <p className="cc-muted">
                Share via secure out-of-band channel. Valid until {formatDateTime(issuedEnrollToken.expiresAt)}.
              </p>
            </div>
            <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => setIssuedEnrollToken(null)}>
              Dismiss
            </button>
          </div>
          <div className="cc-code-box" style={{ marginTop: 10 }}>
            {issuedEnrollToken.enrollmentToken}
          </div>
        </div>
      )}

      <div className="cc-panel">
        <div className="cc-row">
          <input
            className="cc-input"
            style={{ flex: '1 1 220px' }}
            placeholder="Search staff name, email, or code..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select className="cc-select" style={{ width: 200 }} value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
            <option value="">All Roles</option>
            {(rolesMeta.roles || []).map((r) => (
              <option key={r.role_key} value={r.role_key}>
                {r.display_name} ({r.role_key})
              </option>
            ))}
          </select>
          <select className="cc-select" style={{ width: 160 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="SUSPENDED">SUSPENDED</option>
            <option value="DEACTIVATED">DEACTIVATED</option>
          </select>
          <button type="button" className="cc-btn cc-btn-secondary" onClick={loadData}>
            Filter
          </button>
        </div>
      </div>

      <div className="cc-grid cc-grid-2">
        <div className="cc-panel">
          <h3 style={{ marginBottom: 12 }}>Staff Roster ({staffList.length})</h3>
          {loading ? (
            <div className="cc-empty">Loading staff accounts...</div>
          ) : (
            <div className="cc-table-wrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Staff</th>
                    <th>Role</th>
                    <th>MFA</th>
                    <th>Status / Sessions</th>
                  </tr>
                </thead>
                <tbody>
                  {staffList.map((s) => (
                    <tr
                      key={s.staff_id}
                      style={{
                        cursor: 'pointer',
                        background: selectedId === s.staff_id ? 'rgba(99, 102, 241, 0.14)' : undefined,
                      }}
                      onClick={() => openDetail(s.staff_id)}
                    >
                      <td>
                        <strong>{s.name}</strong>
                        <div className="cc-muted">
                          {s.staff_code} · {s.email}
                        </div>
                      </td>
                      <td>
                        <div>{s.role_key}</div>
                        <div className="cc-muted">{s.department_name || 'Unassigned'}</div>
                      </td>
                      <td>
                        <StatusPill value={s.mfa_enabled ? 'ACTIVE' : 'DISABLED'} />
                      </td>
                      <td>
                        <StatusPill value={s.status} />{' '}
                        <span className="cc-muted">{s.active_sessions} active</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="cc-panel">
          {!selectedId ? (
            <div className="cc-empty">Select a staff member to manage RBAC, MFA, and active sessions.</div>
          ) : detailLoading ? (
            <div className="cc-empty">Loading staff details...</div>
          ) : selected ? (
            <div className="cc-form">
              <div className="cc-header-row">
                <div>
                  <h3>
                    {selected.name} <span className="cc-muted">({selected.staff_code})</span>
                  </h3>
                  <p className="cc-muted">
                    {selected.email} · {selected.role_display_name} ({selected.role_key})
                  </p>
                  <p className="cc-muted">
                    Dept: <strong>{selected.department_name || 'Unassigned'}</strong>
                    {selected.team_name ? ` · Team: ${selected.team_name}` : ''}
                    {selected.reports_to_name ? ` · Reports To: ${selected.reports_to_name}` : ''}
                  </p>
                </div>
                <div className="cc-row">
                  <StatusPill value={selected.status} />
                  <StatusPill value={selected.mfa_enabled ? 'ACTIVE' : 'DISABLED'} />
                </div>
              </div>

              {!isOwnerRow && !isSelf && (
                <div className="cc-row">
                  <PermissionGate permission="platform.staff.manage">
                    <button
                      type="button"
                      className="cc-btn cc-btn-secondary cc-btn-sm"
                      onClick={() => {
                        setEditForm({ roleKey: selected.role_key, status: selected.status, reason: '' });
                        setEditOpen(true);
                      }}
                    >
                      Role / Status
                    </button>
                    <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={openPermMatrix}>
                      Permission Overrides
                    </button>
                  </PermissionGate>
                  <PermissionGate permission="platform.staff.mfa.enroll.authorize">
                    {!selected.mfa_enabled && (
                      <button
                        type="button"
                        className="cc-btn cc-btn-sm"
                        onClick={() =>
                          setMfaModal({ mode: 'AUTHORIZE', staffId: selected.staff_id, name: selected.name })
                        }
                      >
                        Authorize MFA Enroll
                      </button>
                    )}
                  </PermissionGate>
                  <PermissionGate permission="platform.staff.mfa.reset">
                    {selected.mfa_enabled && (
                      <button
                        type="button"
                        className="cc-btn cc-btn-danger cc-btn-sm"
                        onClick={() => setMfaModal({ mode: 'RESET', staffId: selected.staff_id, name: selected.name })}
                      >
                        Reset MFA
                      </button>
                    )}
                  </PermissionGate>
                  <PermissionGate permission="platform.sessions.revoke">
                    <button
                      type="button"
                      className="cc-btn cc-btn-danger cc-btn-sm"
                      onClick={() => handleRevokeSessions(selected.staff_id)}
                    >
                      Revoke Sessions
                    </button>
                  </PermissionGate>
                </div>
              )}

              {isOwnerRow && (
                <div className="cc-alert cc-alert-info">
                  PLATFORM_OWNER governance actions are restricted to the offline host CLI for separation of duties.
                </div>
              )}

              <div>
                <h4>Effective Permissions ({selected.effective_permissions?.length || 0})</h4>
                <div className="cc-row" style={{ marginTop: 6 }}>
                  {(selected.effective_permissions || []).map((p) => (
                    <span key={p} className="cc-pill">
                      {p}
                    </span>
                  ))}
                </div>
              </div>

              <div>
                <h4>Recent Sessions ({detail.sessions?.length || 0})</h4>
                {detail.sessions?.length === 0 ? (
                  <div className="cc-empty">No sessions recorded.</div>
                ) : (
                  <div className="cc-table-wrap" style={{ marginTop: 6 }}>
                    <table className="cc-table">
                      <thead>
                        <tr>
                          <th>ID</th>
                          <th>IP / Agent</th>
                          <th>Created</th>
                          <th>State</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.sessions.slice(0, 8).map((sess) => (
                          <tr key={sess.session_id}>
                            <td>#{sess.session_id}</td>
                            <td>
                              <div>{sess.ip_address || '—'}</div>
                              <div className="cc-muted">{String(sess.user_agent || '').slice(0, 36)}</div>
                            </td>
                            <td>{formatDateTime(sess.created_at)}</td>
                            <td>
                              <StatusPill value={sess.is_revoked ? 'REVOKED' : 'ACTIVE'} />
                              {sess.revoked_reason && <div className="cc-muted">{sess.revoked_reason}</div>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {createOpen && hasPermission('platform.staff.manage') && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Provision Staff Account">
          <form className="cc-modal cc-form" onSubmit={handleCreateSubmit}>
            <h3>Provision Non-Owner Staff Account</h3>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Full Name</label>
                <input
                  className="cc-input"
                  value={createForm.name}
                  onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                  required
                />
              </div>
              <div className="cc-field">
                <label>Role</label>
                <select
                  className="cc-select"
                  value={createForm.roleKey}
                  onChange={(e) => setCreateForm({ ...createForm, roleKey: e.target.value })}
                >
                  {assignableRoles.map((r) => (
                    <option key={r.role_key} value={r.role_key}>
                      {r.display_name} ({r.role_key})
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Work Email</label>
                <input
                  className="cc-input"
                  type="email"
                  value={createForm.email}
                  onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })}
                  required
                />
              </div>
              <div className="cc-field">
                <label>Phone (Optional)</label>
                <input
                  className="cc-input"
                  value={createForm.phone}
                  onChange={(e) => setCreateForm({ ...createForm, phone: e.target.value })}
                />
              </div>
            </div>
            <div className="cc-field">
              <label>Primary Department (Required)</label>
              <select
                className="cc-select"
                value={createForm.departmentId}
                onChange={(e) => setCreateForm({ ...createForm, departmentId: e.target.value })}
                required
              >
                <option value="">Select active department...</option>
                {departments.map((d) => (
                  <option key={d.department_id} value={String(d.department_id)}>
                    {d.name} ({d.department_code})
                  </option>
                ))}
              </select>
            </div>
            <div className="cc-field">
              <label>Employment Type (Required)</label>
              <select
                className="cc-select"
                value={createForm.employmentType}
                onChange={(e) => setCreateForm({ ...createForm, employmentType: e.target.value })}
                required
              >
                <option value="FULL_TIME">FULL_TIME</option>
                <option value="PART_TIME">PART_TIME</option>
                <option value="CONTRACT">CONTRACT</option>
                <option value="INTERN">INTERN</option>
              </select>
            </div>
            <div className="cc-field">
              <label>Administrative Exception Justification (min 15 chars)</label>
              <textarea
                className="cc-textarea"
                minLength={15}
                maxLength={500}
                value={createForm.exceptionJustification}
                onChange={(e) => setCreateForm({ ...createForm, exceptionJustification: e.target.value })}
                placeholder="Exceptional administrative reason for bypassing invitation onboarding"
                required
              />
            </div>
            <div className="cc-field">
              <label>Initial Staff Password (min 12 chars)</label>
              <input
                className="cc-input"
                type="password"
                minLength={12}
                value={createForm.initialPassword}
                onChange={(e) => setCreateForm({ ...createForm, initialPassword: e.target.value })}
                required
              />
            </div>
            <div className="cc-field">
              <label>Your Owner Password Confirmation</label>
              <input
                className="cc-input"
                type="password"
                value={createForm.actorPassword}
                onChange={(e) => setCreateForm({ ...createForm, actorPassword: e.target.value })}
                required
              />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="cc-btn" disabled={busy}>
                {busy ? 'Creating...' : 'Create Staff Account'}
              </button>
            </div>
          </form>
        </div>
      )}

      {editOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Update Staff Role or Status">
          <form className="cc-modal cc-form" onSubmit={handleEditSubmit}>
            <h3>Update Staff Role / Account Status</h3>
            <div className="cc-field">
              <label>Assigned Role</label>
              <select
                className="cc-select"
                value={editForm.roleKey}
                onChange={(e) => setEditForm({ ...editForm, roleKey: e.target.value })}
              >
                {assignableRoles.map((r) => (
                  <option key={r.role_key} value={r.role_key}>
                    {r.display_name} ({r.role_key})
                  </option>
                ))}
              </select>
            </div>
            <div className="cc-field">
              <label>Account Status</label>
              <select
                className="cc-select"
                value={editForm.status}
                onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="SUSPENDED">SUSPENDED</option>
                <option value="DEACTIVATED">DEACTIVATED</option>
              </select>
            </div>
            <div className="cc-field">
              <label>Audit Reason (5-250 chars)</label>
              <textarea
                className="cc-textarea"
                minLength={5}
                maxLength={250}
                value={editForm.reason}
                onChange={(e) => setEditForm({ ...editForm, reason: e.target.value })}
                required
              />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setEditOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="cc-btn" disabled={busy}>
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {mfaModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Staff MFA Authorization">
          <form className="cc-modal cc-form" onSubmit={handleMfaModalSubmit}>
            <h3>
              {mfaModal.mode === 'AUTHORIZE'
                ? `Authorize MFA Enrollment (${mfaModal.name})`
                : `Reset Staff MFA (${mfaModal.name})`}
            </h3>
            <div className="cc-field">
              <label>Your Owner Password</label>
              <input
                className="cc-input"
                type="password"
                value={mfaPassword}
                onChange={(e) => setMfaPassword(e.target.value)}
                required
              />
            </div>
            <div className="cc-field">
              <label>Operational Reason (5-250 chars)</label>
              <textarea
                className="cc-textarea"
                minLength={5}
                maxLength={250}
                value={mfaReason}
                onChange={(e) => setMfaReason(e.target.value)}
                required
              />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setMfaModal(null)}>
                Cancel
              </button>
              <button type="submit" className={mfaModal.mode === 'RESET' ? 'cc-btn cc-btn-danger' : 'cc-btn'} disabled={busy}>
                {mfaModal.mode === 'AUTHORIZE' ? 'Issue Enrollment Token' : 'Confirm MFA Reset'}
              </button>
            </div>
          </form>
        </div>
      )}

      {permOpen && selected && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Permission Overrides">
          <form className="cc-modal cc-form" onSubmit={handlePermSubmit} style={{ maxWidth: 780 }}>
            <h3>Permission Overrides Matrix — {selected.name}</h3>
            <div className="cc-table-wrap" style={{ maxHeight: 340, overflowY: 'auto' }}>
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Permission</th>
                    <th>Role Default</th>
                    <th>Override Effect</th>
                  </tr>
                </thead>
                <tbody>
                  {(rolesMeta.permissions || []).map((perm) => (
                    <tr key={perm.permission_key}>
                      <td>
                        <code>{perm.permission_key}</code>
                        <div className="cc-muted">{perm.description}</div>
                      </td>
                      <td>
                        <StatusPill value={roleDefaults.has(perm.permission_key) ? 'ALLOW' : 'DENY'} />
                      </td>
                      <td>
                        <select
                          className="cc-select"
                          value={overrideDraft[perm.permission_key] || 'INHERIT'}
                          onChange={(e) =>
                            setOverrideDraft({ ...overrideDraft, [perm.permission_key]: e.target.value })
                          }
                        >
                          <option value="INHERIT">INHERIT (Role Default)</option>
                          <option value="ALLOW">ALLOW Override</option>
                          <option value="DENY">DENY Override</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Your Owner Password</label>
                <input
                  className="cc-input"
                  type="password"
                  value={permPassword}
                  onChange={(e) => setPermPassword(e.target.value)}
                  required
                />
              </div>
              <div className="cc-field">
                <label>Audit Reason (5-250 chars)</label>
                <input
                  className="cc-input"
                  minLength={5}
                  maxLength={250}
                  value={permReason}
                  onChange={(e) => setPermReason(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setPermOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="cc-btn" disabled={busy}>
                Apply Permission Matrix
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
