import { useCallback, useEffect, useState } from 'react';
import {
  appointDepartmentManager,
  createDepartment,
  createDepartmentTeam,
  deactivateDepartment,
  getDepartmentDetail,
  getDepartmentHierarchy,
  getDepartmentHistory,
  listDepartments,
  listStaff,
  updateDepartment,
  updateDepartmentTeam,
} from '../api/platformApi';
import PermissionGate from '../components/PermissionGate';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, getApiError } from '../utils/format';

export default function DepartmentsPage() {
  const { staff: me, hasPermission } = useAuth();
  const [departments, setDepartments] = useState([]);
  const [staffRoster, setStaffRoster] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [hierarchy, setHierarchy] = useState(null);
  const [history, setHistory] = useState([]);
  const [tab, setTab] = useState('OVERVIEW'); // OVERVIEW | HIERARCHY | TEAMS | HISTORY
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  // Create/Edit Dept
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ department_code: '', name: '', description: '' });
  const [editOpen, setEditOpen] = useState(false);
  const [editForm, setEditForm] = useState({ name: '', description: '', status: 'ACTIVE' });

  // Manager Appointment / Deactivation
  const [mgrOpen, setMgrOpen] = useState(false);
  const [mgrForm, setMgrForm] = useState({ manager_staff_id: '', reason: '', actorPassword: '' });
  const [deactOpen, setDeactOpen] = useState(false);
  const [deactForm, setDeactForm] = useState({ reason: '', actorPassword: '' });

  // Team Create / Lead Appointment
  const [teamOpen, setTeamOpen] = useState(false);
  const [teamForm, setTeamForm] = useState({ name: '', description: '', team_lead_staff_id: '', reason: '', actorPassword: '' });
  const [leadModal, setLeadModal] = useState(null); // team object
  const [leadForm, setLeadForm] = useState({ team_lead_staff_id: '', status: 'ACTIVE', reason: '', actorPassword: '' });

  const loadDepartments = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [deptRes, staffRes] = await Promise.all([
        listDepartments({ include_inactive: true }),
        hasPermission('platform.staff.read') ? listStaff({}) : Promise.resolve({ data: { staff: [] } }),
      ]);
      const list = deptRes.data.departments || [];
      setDepartments(list);
      setStaffRoster(staffRes.data.staff || []);
      if (list.length > 0 && !selectedId) {
        setSelectedId(list[0].department_id);
      }
    } catch (err) {
      setError(getApiError(err, 'Unable to load departments.'));
    } finally {
      setLoading(false);
    }
  }, [hasPermission, selectedId]);

  const loadSelectedDetail = useCallback(async (deptId) => {
    if (!deptId) return;
    setDetailLoading(true);
    setError('');
    try {
      const [dRes, hRes, histRes] = await Promise.all([
        getDepartmentDetail(deptId),
        getDepartmentHierarchy(deptId),
        getDepartmentHistory(deptId),
      ]);
      setDetail(dRes.data);
      setHierarchy(hRes.data);
      setHistory(histRes.data.history || []);
    } catch (err) {
      setError(getApiError(err, 'Unable to load department details.'));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      listDepartments({ include_inactive: true }),
      hasPermission('platform.staff.read') ? listStaff({}) : Promise.resolve({ data: { staff: [] } }),
    ])
      .then(([deptRes, staffRes]) => {
        if (!active) return;
        const list = deptRes.data.departments || [];
        setDepartments(list);
        setStaffRoster(staffRes.data.staff || []);
        setSelectedId((prev) => prev || (list[0]?.department_id ?? null));
        setError('');
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load departments.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [hasPermission]);

  useEffect(() => {
    if (!selectedId) return undefined;
    let active = true;
    Promise.all([getDepartmentDetail(selectedId), getDepartmentHierarchy(selectedId), getDepartmentHistory(selectedId)])
      .then(([dRes, hRes, histRes]) => {
        if (!active) return;
        setDetail(dRes.data);
        setHierarchy(hRes.data);
        setHistory(histRes.data.history || []);
        setDetailLoading(false);
      })
      .catch((err) => {
        if (active) {
          setError(getApiError(err, 'Unable to load department details.'));
          setDetailLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  const dept = detail?.department;
  const isOwner = me?.role_key === 'PLATFORM_OWNER';
  const isCurrentDeptManager = dept && Number(dept.manager_staff_id) === Number(me?.staff_id);
  const canManageTeams = isOwner || (isCurrentDeptManager && hasPermission('platform.departments.teams.manage'));

  const activeNonOwnerStaff = staffRoster.filter(
    (s) => s.status === 'ACTIVE' && s.mfa_enabled && s.role_key !== 'PLATFORM_OWNER'
  );
  const deptMembersActive = (detail?.members || []).filter((m) => m.status === 'ACTIVE' && m.mfa_enabled);

  const handleCreateDept = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      const res = await createDepartment(createForm);
      setCreateOpen(false);
      setCreateForm({ department_code: '', name: '', description: '' });
      setBanner(`Department ${res.data.department.name} created.`);
      await loadDepartments();
      setSelectedId(res.data.department.department_id);
    } catch (err) {
      setError(getApiError(err, 'Unable to create department.'));
    } finally {
      setBusy(false);
    }
  };

  const handleEditDept = async (e) => {
    e.preventDefault();
    if (!dept) return;
    setBusy(true);
    setError('');
    try {
      await updateDepartment(dept.department_id, editForm);
      setEditOpen(false);
      setBanner(`Department ${editForm.name} updated.`);
      await Promise.all([loadDepartments(), loadSelectedDetail(dept.department_id)]);
    } catch (err) {
      setError(getApiError(err, 'Unable to update department.'));
    } finally {
      setBusy(false);
    }
  };

  const handleAppointManager = async (e) => {
    e.preventDefault();
    if (!dept) return;
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await appointDepartmentManager(dept.department_id, {
        manager_staff_id: mgrForm.manager_staff_id ? Number(mgrForm.manager_staff_id) : null,
        reason: mgrForm.reason.trim(),
        actorPassword: mgrForm.actorPassword,
      });
      setMgrOpen(false);
      setMgrForm({ manager_staff_id: '', reason: '', actorPassword: '' });
      setBanner('Department manager updated; reporting hierarchy and open escalations/reviews synchronized.');
      await Promise.all([loadDepartments(), loadSelectedDetail(dept.department_id)]);
    } catch (err) {
      setError(getApiError(err, 'Unable to update department manager.'));
    } finally {
      setBusy(false);
    }
  };

  const handleDeactivateDept = async (e) => {
    e.preventDefault();
    if (!dept) return;
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await deactivateDepartment(dept.department_id, {
        reason: deactForm.reason.trim(),
        actorPassword: deactForm.actorPassword,
      });
      setDeactOpen(false);
      setDeactForm({ reason: '', actorPassword: '' });
      setBanner(`Department ${dept.name} deactivated cleanly with history preserved.`);
      await Promise.all([loadDepartments(), loadSelectedDetail(dept.department_id)]);
    } catch (err) {
      setError(getApiError(err, 'Unable to deactivate department.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTeam = async (e) => {
    e.preventDefault();
    if (!dept) return;
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await createDepartmentTeam(dept.department_id, {
        name: teamForm.name.trim(),
        description: teamForm.description.trim() || null,
        team_lead_staff_id: teamForm.team_lead_staff_id ? Number(teamForm.team_lead_staff_id) : null,
        reason: teamForm.reason.trim() || undefined,
        actorPassword: teamForm.actorPassword || undefined,
      });
      setTeamOpen(false);
      setTeamForm({ name: '', description: '', team_lead_staff_id: '', reason: '', actorPassword: '' });
      setBanner('Team created.');
      await Promise.all([loadDepartments(), loadSelectedDetail(dept.department_id)]);
    } catch (err) {
      setError(getApiError(err, 'Unable to create team.'));
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateTeamLead = async (e) => {
    e.preventDefault();
    if (!dept || !leadModal) return;
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await updateDepartmentTeam(dept.department_id, leadModal.team_id, {
        team_lead_staff_id: leadForm.team_lead_staff_id ? Number(leadForm.team_lead_staff_id) : null,
        status: leadForm.status,
        reason: leadForm.reason.trim(),
        actorPassword: leadForm.actorPassword,
      });
      setLeadModal(null);
      setBanner('Team leadership updated and pending reviews synchronized.');
      await Promise.all([loadDepartments(), loadSelectedDetail(dept.department_id)]);
    } catch (err) {
      setError(getApiError(err, 'Unable to update team.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Departments & Organisational Hierarchy</h1>
          <p className="cc-muted">
            Owner-governed departments, manager appointments, team leads, reporting trees, and deactivation safeguards.
          </p>
        </div>
        <PermissionGate permission="platform.departments.manage">
          <button type="button" className="cc-btn" onClick={() => setCreateOpen(true)}>
            + Create Department
          </button>
        </PermissionGate>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {banner && <div className="cc-alert cc-alert-success">{banner}</div>}

      <div className="cc-grid cc-grid-2">
        <div className="cc-panel">
          <h3 style={{ marginBottom: 12 }}>Departments ({departments.length})</h3>
          {loading ? (
            <div className="cc-empty">Loading departments...</div>
          ) : (
            <div className="cc-table-wrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Department</th>
                    <th>Manager</th>
                    <th>Stats</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {departments.map((d) => (
                    <tr
                      key={d.department_id}
                      style={{
                        cursor: 'pointer',
                        background: Number(selectedId) === Number(d.department_id) ? 'rgba(99, 102, 241, 0.14)' : undefined,
                      }}
                      onClick={() => setSelectedId(d.department_id)}
                    >
                      <td>
                        <strong>{d.name}</strong>
                        <div className="cc-muted">{d.department_code}</div>
                      </td>
                      <td>{d.manager_name || <span className="cc-muted">Unassigned</span>}</td>
                      <td>
                        {d.active_staff_count} staff · {d.active_teams_count} teams
                        <div className="cc-muted">{d.open_tasks_count} open tasks</div>
                      </td>
                      <td>
                        <StatusPill value={d.status} />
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
            <div className="cc-empty">Select a department to view hierarchy, teams, safeguards, and history.</div>
          ) : detailLoading ? (
            <div className="cc-empty">Loading department details...</div>
          ) : dept ? (
            <div className="cc-form">
              <div className="cc-header-row">
                <div>
                  <h3>
                    {dept.name} <span className="cc-muted">({dept.department_code})</span>
                  </h3>
                  <p className="cc-muted">{dept.description || 'No description.'}</p>
                </div>
                <StatusPill value={dept.status} />
              </div>

              <div className="cc-row">
                {isOwner && (
                  <>
                    <button
                      type="button"
                      className="cc-btn cc-btn-secondary cc-btn-sm"
                      onClick={() => {
                        setEditForm({ name: dept.name, description: dept.description || '', status: 'ACTIVE' });
                        setEditOpen(true);
                      }}
                    >
                      Edit Department
                    </button>
                    {dept.status === 'ACTIVE' && (
                      <>
                        <button
                          type="button"
                          className="cc-btn cc-btn-sm"
                          onClick={() => {
                            setMgrForm({
                              manager_staff_id: dept.manager_staff_id ? String(dept.manager_staff_id) : '',
                              reason: '',
                              actorPassword: '',
                            });
                            setMgrOpen(true);
                          }}
                        >
                          {dept.manager_staff_id ? 'Replace / Clear Manager' : 'Appoint Manager'}
                        </button>
                        <button
                          type="button"
                          className="cc-btn cc-btn-danger cc-btn-sm"
                          onClick={() => {
                            setDeactForm({ reason: '', actorPassword: '' });
                            setDeactOpen(true);
                          }}
                        >
                          Deactivate
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>

              <div className="cc-tabs">
                {['OVERVIEW', 'HIERARCHY', 'TEAMS', 'HISTORY'].map((tKey) => (
                  <button
                    key={tKey}
                    type="button"
                    className={`cc-tab ${tab === tKey ? 'active' : ''}`}
                    onClick={() => setTab(tKey)}
                  >
                    {tKey === 'OVERVIEW'
                      ? 'Overview & Safeguards'
                      : tKey === 'HIERARCHY'
                      ? 'Reporting Tree'
                      : tKey === 'TEAMS'
                      ? `Teams (${detail.teams?.length || 0})`
                      : `History (${history.length})`}
                  </button>
                ))}
              </div>

              {tab === 'OVERVIEW' && (
                <div className="cc-form">
                  <div className="cc-alert cc-alert-info">
                    <strong>Current Manager:</strong>{' '}
                    {dept.manager_name ? `${dept.manager_name} (${dept.manager_staff_code})` : 'None (Escalations route to Platform Owner)'}
                  </div>
                  <h4>Deactivation Safeguards</h4>
                  <div className="cc-grid cc-grid-2">
                    <div>Active Staff: <strong>{detail.deactivationSafeguards.blockers.active_staff_count}</strong></div>
                    <div>Active Teams: <strong>{detail.deactivationSafeguards.blockers.active_teams_count}</strong></div>
                    <div>Pending Transfers: <strong>{detail.deactivationSafeguards.blockers.pending_transfers_count}</strong></div>
                    <div>Open Tasks: <strong>{detail.deactivationSafeguards.blockers.open_tasks_count}</strong></div>
                    <div>Open Budgets: <strong>{detail.deactivationSafeguards.blockers.open_budgets_count}</strong></div>
                    <div>Open Expenses: <strong>{detail.deactivationSafeguards.blockers.open_expenses_count}</strong></div>
                  </div>
                </div>
              )}

              {tab === 'HIERARCHY' && hierarchy && (
                <div className="cc-form">
                  <div className="cc-muted">
                    <strong>Owner:</strong> {hierarchy.owner?.name} ({hierarchy.owner?.staff_code})
                  </div>
                  <div className="cc-muted" style={{ paddingLeft: 12 }}>
                    ↳ <strong>Manager:</strong> {hierarchy.manager ? `${hierarchy.manager.name} (${hierarchy.manager.staff_code})` : 'Unassigned'}
                  </div>
                  {hierarchy.teams.map((tm) => (
                    <div key={tm.team_id} style={{ paddingLeft: 24, borderLeft: '2px solid rgba(148,163,184,0.25)' }}>
                      <div>
                        <strong>Team: {tm.name}</strong> · Lead:{' '}
                        {tm.team_lead_name ? `${tm.team_lead_name} (${tm.team_lead_code})` : 'Unassigned'}
                      </div>
                      {tm.members.map((m) => (
                        <div key={m.staff_id} className="cc-muted" style={{ paddingLeft: 16 }}>
                          • {m.name} ({m.role_key})
                        </div>
                      ))}
                    </div>
                  ))}
                  {hierarchy.unassignedTeamMembers.length > 0 && (
                    <div style={{ paddingLeft: 24 }}>
                      <strong>Direct to Manager (No Team):</strong>
                      {hierarchy.unassignedTeamMembers.map((m) => (
                        <div key={m.staff_id} className="cc-muted" style={{ paddingLeft: 12 }}>
                          • {m.name} ({m.role_key})
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === 'TEAMS' && (
                <div className="cc-form">
                  {canManageTeams && dept.status === 'ACTIVE' && (
                    <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
                      <button type="button" className="cc-btn cc-btn-sm" onClick={() => setTeamOpen(true)}>
                        + Create Team
                      </button>
                    </div>
                  )}
                  {(detail.teams || []).length === 0 ? (
                    <div className="cc-empty">No teams created in this department yet.</div>
                  ) : (
                    <div className="cc-table-wrap">
                      <table className="cc-table">
                        <thead>
                          <tr>
                            <th>Team</th>
                            <th>Team Lead</th>
                            <th>Status</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.teams.map((tm) => (
                            <tr key={tm.team_id}>
                              <td>
                                <strong>{tm.name}</strong>
                                <div className="cc-muted">{tm.member_count} active</div>
                              </td>
                              <td>{tm.team_lead_name || 'Unassigned'}</td>
                              <td><StatusPill value={tm.status} /></td>
                              <td>
                                {canManageTeams && tm.status === 'ACTIVE' && (
                                  <button
                                    type="button"
                                    className="cc-btn cc-btn-secondary cc-btn-sm"
                                    onClick={() => {
                                      setLeadModal(tm);
                                      setLeadForm({
                                        team_lead_staff_id: tm.team_lead_staff_id ? String(tm.team_lead_staff_id) : '',
                                        status: 'ACTIVE',
                                        reason: '',
                                        actorPassword: '',
                                      });
                                    }}
                                  >
                                    Manage Lead / Status
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {tab === 'HISTORY' && (
                <div className="cc-table-wrap">
                  <table className="cc-table">
                    <thead>
                      <tr>
                        <th>Staff</th>
                        <th>Change</th>
                        <th>Reason</th>
                        <th>When</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="cc-empty">No historical assignments recorded.</td>
                        </tr>
                      ) : (
                        history.map((h) => (
                          <tr key={h.history_id}>
                            <td>{h.staff_name}</td>
                            <td>
                              <span className="cc-pill">{h.change_type}</span>
                              <div className="cc-muted">{h.from_org_role || '—'} → {h.to_org_role}</div>
                            </td>
                            <td>{h.reason || '—'}</td>
                            <td className="cc-muted">{formatDateTime(h.created_at)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {createOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Create Department">
          <form className="cc-modal cc-form" onSubmit={handleCreateDept}>
            <h3>Create Department</h3>
            <div className="cc-field">
              <label>Department Code</label>
              <input
                className="cc-input"
                placeholder="DEPT-LEGAL"
                value={createForm.department_code}
                onChange={(e) => setCreateForm({ ...createForm, department_code: e.target.value })}
                required
              />
            </div>
            <div className="cc-field">
              <label>Department Name</label>
              <input
                className="cc-input"
                value={createForm.name}
                onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                required
              />
            </div>
            <div className="cc-field">
              <label>Description</label>
              <textarea
                className="cc-textarea"
                value={createForm.description}
                onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
              />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setCreateOpen(false)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Create</button>
            </div>
          </form>
        </div>
      )}

      {editOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Edit Department">
          <form className="cc-modal cc-form" onSubmit={handleEditDept}>
            <h3>Edit Department</h3>
            <div className="cc-field">
              <label>Name</label>
              <input className="cc-input" value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Description</label>
              <textarea className="cc-textarea" value={editForm.description} onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setEditOpen(false)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Save</button>
            </div>
          </form>
        </div>
      )}

      {mgrOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Appoint Manager">
          <form className="cc-modal cc-form" onSubmit={handleAppointManager}>
            <h3>Appoint / Replace Department Manager</h3>
            <div className="cc-field">
              <label>Manager (Active + MFA Required)</label>
              <select className="cc-select" value={mgrForm.manager_staff_id} onChange={(e) => setMgrForm({ ...mgrForm, manager_staff_id: e.target.value })}>
                <option value="">-- Clear Manager (Unassigned) --</option>
                {activeNonOwnerStaff.map((s) => (
                  <option key={s.staff_id} value={String(s.staff_id)}>
                    {s.name} ({s.staff_code}) · {s.department_name || 'Unassigned'}
                  </option>
                ))}
              </select>
            </div>
            <div className="cc-field">
              <label>Reason (5-250 chars)</label>
              <textarea className="cc-textarea" minLength={5} maxLength={250} value={mgrForm.reason} onChange={(e) => setMgrForm({ ...mgrForm, reason: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Your Owner Password</label>
              <input className="cc-input" type="password" value={mgrForm.actorPassword} onChange={(e) => setMgrForm({ ...mgrForm, actorPassword: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setMgrOpen(false)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Confirm Appointment</button>
            </div>
          </form>
        </div>
      )}

      {deactOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Deactivate Department">
          <form className="cc-modal cc-form" onSubmit={handleDeactivateDept}>
            <h3>Deactivate {dept?.name}</h3>
            <div className="cc-field">
              <label>Deactivation Reason (5-250 chars)</label>
              <textarea className="cc-textarea" minLength={5} maxLength={250} value={deactForm.reason} onChange={(e) => setDeactForm({ ...deactForm, reason: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Your Owner Password</label>
              <input className="cc-input" type="password" value={deactForm.actorPassword} onChange={(e) => setDeactForm({ ...deactForm, actorPassword: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setDeactOpen(false)}>Cancel</button>
              <button type="submit" className="cc-btn cc-btn-danger" disabled={busy}>Deactivate Department</button>
            </div>
          </form>
        </div>
      )}

      {teamOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Create Team">
          <form className="cc-modal cc-form" onSubmit={handleCreateTeam}>
            <h3>Create Team in {dept?.name}</h3>
            <div className="cc-field">
              <label>Team Name</label>
              <input className="cc-input" value={teamForm.name} onChange={(e) => setTeamForm({ ...teamForm, name: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Team Lead (Optional, MFA Required)</label>
              <select className="cc-select" value={teamForm.team_lead_staff_id} onChange={(e) => setTeamForm({ ...teamForm, team_lead_staff_id: e.target.value })}>
                <option value="">No Team Lead Yet</option>
                {deptMembersActive.filter((m) => Number(m.staff_id) !== Number(dept?.manager_staff_id)).map((m) => (
                  <option key={m.staff_id} value={String(m.staff_id)}>{m.name} ({m.staff_code})</option>
                ))}
              </select>
            </div>
            {teamForm.team_lead_staff_id && (
              <>
                <div className="cc-field">
                  <label>Appointment Reason</label>
                  <input className="cc-input" value={teamForm.reason} onChange={(e) => setTeamForm({ ...teamForm, reason: e.target.value })} required />
                </div>
                <div className="cc-field">
                  <label>Your Password Confirmation</label>
                  <input className="cc-input" type="password" value={teamForm.actorPassword} onChange={(e) => setTeamForm({ ...teamForm, actorPassword: e.target.value })} required />
                </div>
              </>
            )}
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setTeamOpen(false)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Create Team</button>
            </div>
          </form>
        </div>
      )}

      {leadModal && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Manage Team Lead">
          <form className="cc-modal cc-form" onSubmit={handleUpdateTeamLead}>
            <h3>Manage Team: {leadModal.name}</h3>
            <div className="cc-field">
              <label>Team Lead</label>
              <select className="cc-select" value={leadForm.team_lead_staff_id} onChange={(e) => setLeadForm({ ...leadForm, team_lead_staff_id: e.target.value })}>
                <option value="">-- Remove Team Lead --</option>
                {deptMembersActive.filter((m) => Number(m.staff_id) !== Number(dept?.manager_staff_id)).map((m) => (
                  <option key={m.staff_id} value={String(m.staff_id)}>{m.name} ({m.staff_code})</option>
                ))}
              </select>
            </div>
            <div className="cc-field">
              <label>Team Status</label>
              <select className="cc-select" value={leadForm.status} onChange={(e) => setLeadForm({ ...leadForm, status: e.target.value })}>
                <option value="ACTIVE">ACTIVE</option>
                <option value="INACTIVE">INACTIVE (Deactivate Team)</option>
              </select>
            </div>
            <div className="cc-field">
              <label>Reason (5-250 chars)</label>
              <textarea className="cc-textarea" minLength={5} maxLength={250} value={leadForm.reason} onChange={(e) => setLeadForm({ ...leadForm, reason: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Your Password Confirmation</label>
              <input className="cc-input" type="password" value={leadForm.actorPassword} onChange={(e) => setLeadForm({ ...leadForm, actorPassword: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setLeadModal(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Apply Changes</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
