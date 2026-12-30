import { useCallback, useEffect, useState } from 'react';
import {
  createDepartmentTask,
  escalateDepartmentTask,
  getDepartmentDetail,
  getDepartmentTaskEvents,
  getDepartmentWorkload,
  listDepartmentTasks,
  listDepartments,
  reviewDepartmentTask,
  updateDepartmentTaskStatus,
} from '../api/platformApi';
import PermissionGate from '../components/PermissionGate';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, getApiError } from '../utils/format';

export default function DepartmentTasksPage() {
  const { staff: me, hasPermission } = useAuth();
  const [departments, setDepartments] = useState([]);
  const [deptId, setDeptId] = useState('');
  const [deptDetail, setDeptDetail] = useState(null);
  const [workload, setWorkload] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [selectedTask, setSelectedTask] = useState(null);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  // Create Task Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [taskForm, setTaskForm] = useState({
    title: '',
    description: '',
    priority: 'MEDIUM',
    weight_points: '1',
    assigned_to_staff_id: '',
  });

  // Review / Escalate Modals
  const [reviewTask, setReviewTask] = useState(null);
  const [reviewForm, setReviewForm] = useState({ decision: 'APPROVE', review_note: '' });
  const [escTask, setEscTask] = useState(null);
  const [escReason, setEscReason] = useState('');

  useEffect(() => {
    listDepartments({ include_inactive: false })
      .then((res) => {
        const list = res.data.departments || [];
        setDepartments(list);
        if (me?.department_id) {
          setDeptId(String(me.department_id));
        } else if (list.length > 0) {
          setDeptId(String(list[0].department_id));
        }
      })
      .catch((err) => setError(getApiError(err, 'Unable to load departments.')));
  }, [me?.department_id]);

  const loadWorkspace = useCallback(async () => {
    if (!deptId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [dRes, wRes, tRes] = await Promise.all([
        getDepartmentDetail(deptId),
        getDepartmentWorkload(deptId),
        listDepartmentTasks(deptId, {}),
      ]);
      setDeptDetail(dRes.data);
      setWorkload(wRes.data.workload || []);
      setTasks(tRes.data.tasks || []);
    } catch (err) {
      setError(getApiError(err, 'Unable to load department task workspace.'));
    } finally {
      setLoading(false);
    }
  }, [deptId]);

  useEffect(() => {
    if (!deptId) return undefined;
    let active = true;
    Promise.all([getDepartmentDetail(deptId), getDepartmentWorkload(deptId), listDepartmentTasks(deptId, {})])
      .then(([dRes, wRes, tRes]) => {
        if (!active) return;
        setDeptDetail(dRes.data);
        setWorkload(wRes.data.workload || []);
        setTasks(tRes.data.tasks || []);
        setError('');
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load department task workspace.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [deptId]);

  const openTimeline = async (task) => {
    setSelectedTask(task);
    try {
      const res = await getDepartmentTaskEvents(task.task_id);
      setEvents(res.data.events || []);
    } catch (err) {
      setError(getApiError(err, 'Unable to load task event history.'));
    }
  };

  const handleCreateTask = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await createDepartmentTask(deptId, {
        ...taskForm,
        weight_points: Number(taskForm.weight_points || 1),
        assigned_to_staff_id: Number(taskForm.assigned_to_staff_id),
      });
      setCreateOpen(false);
      setTaskForm({ title: '', description: '', priority: 'MEDIUM', weight_points: '1', assigned_to_staff_id: '' });
      setBanner('Task assigned.');
      await loadWorkspace();
    } catch (err) {
      setError(getApiError(err, 'Unable to create task.'));
    } finally {
      setBusy(false);
    }
  };

  const handleStatusChange = async (taskId, status) => {
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await updateDepartmentTaskStatus(taskId, { status });
      setBanner(`Task updated to ${status}.`);
      await loadWorkspace();
    } catch (err) {
      setError(getApiError(err, 'Unable to update task status.'));
    } finally {
      setBusy(false);
    }
  };

  const handleReviewSubmit = async (e) => {
    e.preventDefault();
    if (!reviewTask) return;
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await reviewDepartmentTask(reviewTask.task_id, reviewForm);
      setReviewTask(null);
      setReviewForm({ decision: 'APPROVE', review_note: '' });
      setBanner('Task review submitted.');
      await loadWorkspace();
    } catch (err) {
      setError(getApiError(err, 'Unable to review task.'));
    } finally {
      setBusy(false);
    }
  };

  const handleEscalateSubmit = async (e) => {
    e.preventDefault();
    if (!escTask) return;
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await escalateDepartmentTask(escTask.task_id, { escalation_reason: escReason.trim() });
      setEscTask(null);
      setEscReason('');
      setBanner('Task escalated.');
      await loadWorkspace();
    } catch (err) {
      setError(getApiError(err, 'Unable to escalate task.'));
    } finally {
      setBusy(false);
    }
  };

  const canAssignInDept =
    hasPermission('platform.departments.tasks.assign') &&
    (me?.role_key === 'PLATFORM_OWNER' ||
      Number(deptDetail?.department?.manager_staff_id) === Number(me?.staff_id) ||
      Boolean(me?.led_team_id && Number(me?.department_id) === Number(deptId)));

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Department Tasks, Workload & Reviews</h1>
          <p className="cc-muted">
            Team-lead task distribution, workload balance, explicit reviewer ownership, immutable events, and escalations.
          </p>
        </div>
        <div className="cc-row">
          <select className="cc-select" style={{ width: 220 }} value={deptId} onChange={(e) => setDeptId(e.target.value)}>
            {departments.map((d) => (
              <option key={d.department_id} value={String(d.department_id)}>
                {d.name} ({d.department_code})
              </option>
            ))}
          </select>
          {canAssignInDept && (
            <button type="button" className="cc-btn" onClick={() => setCreateOpen(true)}>
              + Assign Task
            </button>
          )}
        </div>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {banner && <div className="cc-alert cc-alert-success">{banner}</div>}

      <div className="cc-panel">
        <h3 style={{ marginBottom: 10 }}>Workload & SLA Distribution</h3>
        {loading ? (
          <div className="cc-empty">Loading workload...</div>
        ) : workload.length === 0 ? (
          <div className="cc-empty">No active staff in view for this department.</div>
        ) : (
          <div className="cc-table-wrap">
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Team</th>
                  <th>Active Tasks</th>
                  <th>Pending Review</th>
                  <th>Open Weight</th>
                  <th>Completed</th>
                </tr>
              </thead>
              <tbody>
                {workload.map((w) => (
                  <tr key={w.staff_id}>
                    <td>
                      <strong>{w.name}</strong> <span className="cc-muted">({w.staff_code})</span>
                    </td>
                    <td>{w.team_name || 'Direct'}</td>
                    <td>{w.active_count}</td>
                    <td>{w.pending_review_count}</td>
                    <td>{w.open_weight_points}</td>
                    <td>{w.approved_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="cc-grid cc-grid-2">
        <div className="cc-panel">
          <h3 style={{ marginBottom: 10 }}>Tasks ({tasks.length})</h3>
          {tasks.length === 0 ? (
            <div className="cc-empty">No tasks found for this department.</div>
          ) : (
            <div className="cc-table-wrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Assignee / Reviewer</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((t) => {
                    const isAssignee = Number(t.assigned_to_staff_id) === Number(me?.staff_id);
                    const canReview =
                      hasPermission('platform.departments.tasks.assign') &&
                      t.status === 'SUBMITTED_FOR_REVIEW' &&
                      !isAssignee &&
                      (Number(t.review_assigned_to_staff_id) === Number(me?.staff_id) ||
                        me?.role_key === 'PLATFORM_OWNER' ||
                        Number(deptDetail?.department?.manager_staff_id) === Number(me?.staff_id));
                    return (
                      <tr key={t.task_id} onClick={() => openTimeline(t)} style={{ cursor: 'pointer' }}>
                        <td>
                          <strong>{t.title}</strong>
                          <div className="cc-muted">
                            {t.task_code} · {t.priority} · Wt {t.weight_points}
                          </div>
                        </td>
                        <td>
                          <div>{t.assigned_to_name}</div>
                          <div className="cc-muted">
                            Reviewer: {t.review_assigned_to_name || t.reviewed_by_name || 'Pending submit'}
                          </div>
                        </td>
                        <td>
                          <StatusPill value={t.status} />
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <div className="cc-row">
                            {isAssignee && t.status === 'ASSIGNED' && (
                              <button
                                type="button"
                                className="cc-btn cc-btn-secondary cc-btn-sm"
                                disabled={busy}
                                onClick={() => handleStatusChange(t.task_id, 'IN_PROGRESS')}
                              >
                                Start
                              </button>
                            )}
                            {isAssignee && ['ASSIGNED', 'IN_PROGRESS', 'CHANGES_REQUESTED'].includes(t.status) && (
                              <button
                                type="button"
                                className="cc-btn cc-btn-sm"
                                disabled={busy}
                                onClick={() => handleStatusChange(t.task_id, 'SUBMITTED_FOR_REVIEW')}
                              >
                                Submit Review
                              </button>
                            )}
                            {canReview && (
                              <button
                                type="button"
                                className="cc-btn cc-btn-sm"
                                onClick={() => {
                                  setReviewTask(t);
                                  setReviewForm({ decision: 'APPROVE', review_note: '' });
                                }}
                              >
                                {Number(t.review_assigned_to_staff_id) === Number(me?.staff_id) ? 'Review' : 'Override Review'}
                              </button>
                            )}
                            {!['APPROVED', 'CANCELLED'].includes(t.status) && (
                              <button
                                type="button"
                                className="cc-btn cc-btn-danger cc-btn-sm"
                                onClick={() => {
                                  setEscTask(t);
                                  setEscReason('');
                                }}
                              >
                                Escalate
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

        <div className="cc-panel">
          <h3 style={{ marginBottom: 10 }}>
            Immutable Task Event Timeline {selectedTask ? `(${selectedTask.task_code})` : ''}
          </h3>
          {!selectedTask ? (
            <div className="cc-empty">Select a task to view its immutable event history.</div>
          ) : events.length === 0 ? (
            <div className="cc-empty">No events recorded.</div>
          ) : (
            <div className="cc-form">
              {events.map((ev) => (
                <div key={ev.task_event_id} style={{ borderBottom: '1px solid rgba(148,163,184,0.18)', paddingBottom: 8 }}>
                  <div className="cc-row" style={{ justifyContent: 'space-between' }}>
                    <span className="cc-pill">{ev.event_type}</span>
                    <span className="cc-muted">{formatDateTime(ev.created_at)}</span>
                  </div>
                  <div style={{ marginTop: 4 }}>
                    By <strong>{ev.actor_name}</strong>
                    {ev.to_status ? ` · ${ev.from_status || 'NEW'} → ${ev.to_status}` : ''}
                    {ev.to_reviewer_name ? ` · Reviewer: ${ev.to_reviewer_name}` : ''}
                    {ev.escalated_to_name ? ` · Escalated to: ${ev.escalated_to_name}` : ''}
                  </div>
                  {ev.note && <div className="cc-muted">{ev.note}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {createOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Assign Department Task">
          <form className="cc-modal cc-form" onSubmit={handleCreateTask}>
            <h3>Assign Task in {deptDetail?.department?.name}</h3>
            <div className="cc-field">
              <label>Task Title</label>
              <input className="cc-input" value={taskForm.title} onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })} required />
            </div>
            <div className="cc-field">
              <label>Assignee</label>
              <select className="cc-select" value={taskForm.assigned_to_staff_id} onChange={(e) => setTaskForm({ ...taskForm, assigned_to_staff_id: e.target.value })} required>
                <option value="">Select department member...</option>
                {(deptDetail?.members || []).filter((m) => m.status === 'ACTIVE').map((m) => (
                  <option key={m.staff_id} value={String(m.staff_id)}>
                    {m.name} ({m.team_name || 'Direct'})
                  </option>
                ))}
              </select>
            </div>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>Priority</label>
                <select className="cc-select" value={taskForm.priority} onChange={(e) => setTaskForm({ ...taskForm, priority: e.target.value })}>
                  <option value="LOW">LOW</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="HIGH">HIGH</option>
                  <option value="URGENT">URGENT</option>
                </select>
              </div>
              <div className="cc-field">
                <label>Workload Weight (1-10)</label>
                <input className="cc-input" type="number" min={1} max={10} value={taskForm.weight_points} onChange={(e) => setTaskForm({ ...taskForm, weight_points: e.target.value })} />
              </div>
            </div>
            <div className="cc-field">
              <label>Description</label>
              <textarea className="cc-textarea" value={taskForm.description} onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })} />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setCreateOpen(false)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Assign Task</button>
            </div>
          </form>
        </div>
      )}

      {reviewTask && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Review Task">
          <form className="cc-modal cc-form" onSubmit={handleReviewSubmit}>
            <h3>Review Task: {reviewTask.task_code}</h3>
            {Number(reviewTask.review_assigned_to_staff_id) !== Number(me?.staff_id) && (
              <div className="cc-alert cc-alert-warning">
                Reviewer Override: Originally assigned to {reviewTask.review_assigned_to_name}. Minimum 10-char justification required.
              </div>
            )}
            <div className="cc-field">
              <label>Decision</label>
              <select className="cc-select" value={reviewForm.decision} onChange={(e) => setReviewForm({ ...reviewForm, decision: e.target.value })}>
                <option value="APPROVE">APPROVE</option>
                <option value="REQUEST_CHANGES">REQUEST_CHANGES</option>
              </select>
            </div>
            <div className="cc-field">
              <label>Review Note / Justification</label>
              <textarea className="cc-textarea" minLength={5} maxLength={500} value={reviewForm.review_note} onChange={(e) => setReviewForm({ ...reviewForm, review_note: e.target.value })} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setReviewTask(null)}>Cancel</button>
              <button type="submit" className="cc-btn" disabled={busy}>Submit Review</button>
            </div>
          </form>
        </div>
      )}

      {escTask && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Escalate Task">
          <form className="cc-modal cc-form" onSubmit={handleEscalateSubmit}>
            <h3>Escalate Task: {escTask.task_code}</h3>
            <p className="cc-muted">
              {deptDetail?.department?.manager_name
                ? `Routes to Department Manager (${deptDetail.department.manager_name}), or Owner if escalated by Manager.`
                : 'Department has no appointed Manager — escalation routes directly to Platform Owner.'}
            </p>
            <div className="cc-field">
              <label>Escalation Reason (5-255 chars)</label>
              <textarea className="cc-textarea" minLength={5} maxLength={255} value={escReason} onChange={(e) => setEscReason(e.target.value)} required />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setEscTask(null)}>Cancel</button>
              <button type="submit" className="cc-btn cc-btn-danger" disabled={busy}>Escalate</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
