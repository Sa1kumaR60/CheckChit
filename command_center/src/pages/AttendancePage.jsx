import { useCallback, useEffect, useState } from 'react';
import {
  checkInAttendance,
  checkOutAttendance,
  correctAttendanceRecord,
  endAttendanceBreak,
  getMonthlyAttendanceReport,
  getMyAttendance,
  listDepartmentSchedules,
  listStaffSchedules,
  listTeamAttendance,
  startAttendanceBreak,
  upsertDepartmentSchedule,
} from '../api/platformApi';
import { useAuth } from '../context/AuthContext';

function fmtDuration(sec) {
  const s = Math.max(0, Number(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${m}m`;
}

export default function AttendancePage() {
  const { hasPermission } = useAuth();
  const canTeam = hasPermission('platform.attendance.read');
  const canCorrect = hasPermission('platform.attendance.correct');
  const canManageSchedules = hasPermission('platform.worktime.apps.manage');

  const [tab, setTab] = useState('my');
  const [myData, setMyData] = useState({ activeRecord: null, activeBreaks: [], records: [], effectiveSchedule: null });
  const [teamRecords, setTeamRecords] = useState([]);
  const [monthly, setMonthly] = useState([]);
  const [deptSchedules, setDeptSchedules] = useState([]);
  const [staffSchedules, setStaffSchedules] = useState([]);
  const [breakType, setBreakType] = useState('SHORT');
  const [breakNote, setBreakNote] = useState('');
  const [correctionTarget, setCorrectionTarget] = useState(null);
  const [correctionReason, setCorrectionReason] = useState('');
  const [correctionCheckOut, setCorrectionCheckOut] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const meRes = await getMyAttendance({ limit: 31 });
      setMyData(meRes.data);
      if (canTeam) {
        const now = new Date();
        const [teamRes, monRes, dsRes, ssRes] = await Promise.all([
          listTeamAttendance({}),
          getMonthlyAttendanceReport({ year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 }),
          listDepartmentSchedules(),
          listStaffSchedules({}),
        ]);
        setTeamRecords(teamRes.data?.records || []);
        setMonthly(monRes.data?.summary || []);
        setDeptSchedules(dsRes.data?.schedules || []);
        setStaffSchedules(ssRes.data?.schedules || []);
      }
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to load attendance data.');
    } finally {
      setLoading(false);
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

  const handleAction = async (fn, successText) => {
    setErrorMsg('');
    setStatusMsg('');
    try {
      await fn();
      setStatusMsg(successText);
      await loadData();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Action failed.');
    }
  };

  const submitCorrection = async (e) => {
    e.preventDefault();
    if (!correctionTarget) return;
    await handleAction(
      () =>
        correctAttendanceRecord(correctionTarget.attendance_id, {
          check_out_at: correctionCheckOut ? new Date(correctionCheckOut).toISOString() : undefined,
          reason: correctionReason,
        }),
      'Attendance record corrected and audited.'
    );
    setCorrectionTarget(null);
    setCorrectionReason('');
    setCorrectionCheckOut('');
  };

  const active = myData.activeRecord;

  return (
    <div className="cc-stack" style={{ gap: 16 }}>
      <div className="cc-page-header">
        <div>
          <h1 className="cc-page-title">Attendance & Schedules</h1>
          <p className="cc-muted">Daily check-in/out, paid/unpaid break tracking, and schedule snapshots (UTC stored, schedule timezone evaluated).</p>
        </div>
        <div className="cc-row" style={{ gap: 8 }}>
          <button type="button" className={`cc-btn ${tab === 'my' ? 'cc-btn-primary' : 'cc-btn-secondary'} cc-btn-sm`} onClick={() => setTab('my')}>
            My Attendance
          </button>
          {canTeam && (
            <>
              <button type="button" className={`cc-btn ${tab === 'team' ? 'cc-btn-primary' : 'cc-btn-secondary'} cc-btn-sm`} onClick={() => setTab('team')}>
                Team Records
              </button>
              <button type="button" className={`cc-btn ${tab === 'monthly' ? 'cc-btn-primary' : 'cc-btn-secondary'} cc-btn-sm`} onClick={() => setTab('monthly')}>
                Monthly Report
              </button>
              <button type="button" className={`cc-btn ${tab === 'schedules' ? 'cc-btn-primary' : 'cc-btn-secondary'} cc-btn-sm`} onClick={() => setTab('schedules')}>
                Schedules
              </button>
            </>
          )}
        </div>
      </div>

      {statusMsg && <div className="cc-alert cc-alert-success">{statusMsg}</div>}
      {errorMsg && <div className="cc-alert cc-alert-danger">{errorMsg}</div>}

      {tab === 'my' && (
        <div className="cc-stack" style={{ gap: 16 }}>
          <div className="cc-panel" style={{ padding: 16 }}>
            <div className="cc-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: '1rem' }}>
                  Today Status: <span className="cc-pill cc-pill-info">{active ? active.status : 'NOT CHECKED IN'}</span>
                </div>
                {myData.effectiveSchedule && (
                  <div className="cc-muted" style={{ fontSize: '0.82rem', marginTop: 4 }}>
                    Schedule ({myData.effectiveSchedule.schedule_source}): {myData.effectiveSchedule.shift_start_time}–{myData.effectiveSchedule.shift_end_time} ({myData.effectiveSchedule.timezone}) · Grace {myData.effectiveSchedule.late_grace_minutes}m
                  </div>
                )}
              </div>

              <div className="cc-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                {!active && (
                  <button id="cc-att-checkin" type="button" className="cc-btn cc-btn-primary" onClick={() => handleAction(() => checkInAttendance(), 'Checked in successfully.')}>
                    Check In
                  </button>
                )}
                {active?.status === 'CHECKED_IN' && (
                  <>
                    <select className="cc-input" style={{ width: 'auto' }} value={breakType} onChange={(e) => setBreakType(e.target.value)}>
                      <option value="SHORT">Short Break (Paid)</option>
                      <option value="MEAL">Meal Break (Unpaid)</option>
                      <option value="OTHER">Other Break</option>
                    </select>
                    <input className="cc-input" style={{ width: 160 }} placeholder="Break note (optional)" value={breakNote} onChange={(e) => setBreakNote(e.target.value)} />
                    <button id="cc-att-break-start" type="button" className="cc-btn cc-btn-secondary" onClick={() => handleAction(() => startAttendanceBreak({ break_type: breakType, note: breakNote || undefined }), 'Break started.')}>
                      Start Break
                    </button>
                    <button id="cc-att-checkout" type="button" className="cc-btn cc-btn-danger" onClick={() => handleAction(() => checkOutAttendance(), 'Checked out successfully.')}>
                      Check Out
                    </button>
                  </>
                )}
                {active?.status === 'ON_BREAK' && (
                  <>
                    <button id="cc-att-break-end" type="button" className="cc-btn cc-btn-primary" onClick={() => handleAction(() => endAttendanceBreak(), 'Break ended.')}>
                      End Break
                    </button>
                    <button id="cc-att-checkout" type="button" className="cc-btn cc-btn-danger" onClick={() => handleAction(() => checkOutAttendance(), 'Checked out successfully.')}>
                      Check Out
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>My Attendance History</h3>
            {loading ? (
              <div className="cc-muted">Loading attendance...</div>
            ) : (
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Work Date</th>
                    <th>Status</th>
                    <th>Class</th>
                    <th>Net Duration</th>
                    <th>Paid / Unpaid Break</th>
                    <th>Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {myData.records.map((r) => (
                    <tr key={r.attendance_id}>
                      <td>{String(r.work_date).slice(0, 10)}</td>
                      <td>{r.status}</td>
                      <td>{r.day_classification}</td>
                      <td>{fmtDuration(r.net_attendance_seconds)}</td>
                      <td>{fmtDuration(r.paid_break_seconds)} / {fmtDuration(r.unpaid_break_seconds)}</td>
                      <td>
                        {r.is_late_checkin ? <span className="cc-pill cc-pill-warning">Late</span> : null}{' '}
                        {r.is_auto_checkout ? <span className="cc-pill cc-pill-warning">Auto-Checkout</span> : null}{' '}
                        {r.break_exceeded_alert ? <span className="cc-pill cc-pill-danger">Break &gt;60m</span> : null}{' '}
                        {r.is_corrected ? <span className="cc-pill cc-pill-info">Corrected</span> : null}
                      </td>
                    </tr>
                  ))}
                  {myData.records.length === 0 && (
                    <tr><td colSpan={6} className="cc-muted">No attendance records yet.</td></tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {tab === 'team' && canTeam && (
        <div className="cc-panel" style={{ padding: 16 }}>
          <h3 style={{ marginTop: 0 }}>Team Attendance Records</h3>
          <table className="cc-table">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Department</th>
                <th>Work Date</th>
                <th>Status</th>
                <th>Net</th>
                <th>Flags</th>
                {canCorrect && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {teamRecords.map((r) => (
                <tr key={r.attendance_id}>
                  <td>{r.staff_name} ({r.staff_code})</td>
                  <td>{r.department_name || 'Unassigned'}</td>
                  <td>{String(r.work_date).slice(0, 10)}</td>
                  <td>{r.status} ({r.day_classification})</td>
                  <td>{fmtDuration(r.net_attendance_seconds)}</td>
                  <td>{r.is_late_checkin ? 'Late ' : ''}{r.is_auto_checkout ? 'AutoOut ' : ''}{r.is_corrected ? 'Corrected' : ''}</td>
                  {canCorrect && (
                    <td>
                      <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => setCorrectionTarget(r)}>
                        Correct
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>

          {correctionTarget && (
            <form onSubmit={submitCorrection} className="cc-panel" style={{ padding: 14, marginTop: 14 }}>
              <h4>Correct Attendance #{correctionTarget.attendance_id} ({correctionTarget.staff_name})</h4>
              <div className="cc-form" style={{ gap: 10 }}>
                <label>
                  Check-out Time (optional local)
                  <input type="datetime-local" className="cc-input" value={correctionCheckOut} onChange={(e) => setCorrectionCheckOut(e.target.value)} />
                </label>
                <label>
                  Mandatory Reason
                  <input required minLength={10} className="cc-input" value={correctionReason} onChange={(e) => setCorrectionReason(e.target.value)} placeholder="Explain correction reason..." />
                </label>
                <div className="cc-row" style={{ gap: 8 }}>
                  <button type="submit" className="cc-btn cc-btn-primary cc-btn-sm">Save Correction</button>
                  <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => setCorrectionTarget(null)}>Cancel</button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {tab === 'monthly' && canTeam && (
        <div className="cc-panel" style={{ padding: 16 }}>
          <h3 style={{ marginTop: 0 }}>Monthly Attendance Summary</h3>
          <table className="cc-table">
            <thead>
              <tr>
                <th>Employee</th>
                <th>Recorded Days</th>
                <th>Full / Half / Below</th>
                <th>Late</th>
                <th>Auto-Out</th>
                <th>Net Attendance</th>
              </tr>
            </thead>
            <tbody>
              {monthly.map((m) => (
                <tr key={m.staff_id}>
                  <td>{m.name} ({m.staff_code})</td>
                  <td>{m.recorded_days}</td>
                  <td>{m.full_days} / {m.half_days} / {m.below_half_days}</td>
                  <td>{m.late_checkins}</td>
                  <td>{m.auto_checkouts}</td>
                  <td>{fmtDuration(m.total_net_attendance_seconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'schedules' && canTeam && (
        <div className="cc-stack" style={{ gap: 16 }}>
          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Department Schedules</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Department</th>
                  <th>Timezone</th>
                  <th>Shift</th>
                  <th>Weekly Offs</th>
                  <th>Grace / Full</th>
                  {canManageSchedules && <th>Update</th>}
                </tr>
              </thead>
              <tbody>
                {deptSchedules.map((d) => (
                  <tr key={d.department_id}>
                    <td>{d.department_name} ({d.department_code})</td>
                    <td>{d.timezone}</td>
                    <td>{d.shift_start_time} – {d.shift_end_time}</td>
                    <td>{(d.weekly_off_days || []).join(', ')}</td>
                    <td>{d.late_grace_minutes}m / {d.full_day_minutes}m</td>
                    {canManageSchedules && (
                      <td>
                        <button
                          type="button"
                          className="cc-btn cc-btn-secondary cc-btn-sm"
                          onClick={() =>
                            handleAction(
                              () => upsertDepartmentSchedule(d.department_id, { late_grace_minutes: 15, timezone: d.timezone || 'Asia/Kolkata' }),
                              `Updated ${d.department_name} schedule.`
                            )
                          }
                        >
                          Sync Default
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Individual Employee Schedule Overrides</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Effective</th>
                  <th>Shift</th>
                  <th>Timezone</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {staffSchedules.map((s) => (
                  <tr key={s.staff_schedule_id}>
                    <td>{s.staff_name} ({s.staff_code})</td>
                    <td>{String(s.effective_from).slice(0, 10)} → {s.effective_to ? String(s.effective_to).slice(0, 10) : 'Ongoing'}</td>
                    <td>{s.shift_start_time} – {s.shift_end_time}</td>
                    <td>{s.timezone}</td>
                    <td>{s.is_active ? 'ACTIVE' : 'INACTIVE'}</td>
                  </tr>
                ))}
                {staffSchedules.length === 0 && (
                  <tr><td colSpan={5} className="cc-muted">No individual schedule overrides configured.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
