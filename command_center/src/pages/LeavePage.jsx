import { useCallback, useEffect, useState } from 'react';
import {
  applyLeaveRequest,
  cancelLeaveRequest,
  createHoliday,
  decideLeaveRequest,
  deleteHoliday,
  getMonthlyLeaveReport,
  getMyLeave,
  listHolidays,
  listLeaveTypes,
  listTeamLeave,
} from '../api/platformApi';
import { useAuth } from '../context/AuthContext';

export default function LeavePage() {
  const { hasPermission } = useAuth();
  const canReview = hasPermission('platform.leave.review');
  const canHolidays = hasPermission('platform.leave.holidays.manage');

  const [tab, setTab] = useState('my');
  const [myLeave, setMyLeave] = useState({ leaveYear: new Date().getUTCFullYear(), balances: [], requests: [] });
  const [teamRequests, setTeamRequests] = useState([]);
  const [holidays, setHolidays] = useState([]);
  const [leaveTypes, setLeaveTypes] = useState([]);
  const [monthly, setMonthly] = useState([]);

  const [leaveCode, setLeaveCode] = useState('CL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isHalfDay, setIsHalfDay] = useState(false);
  const [halfDaySlot, setHalfDaySlot] = useState('FIRST_HALF');
  const [reason, setReason] = useState('');

  const [holidayDate, setHolidayDate] = useState('');
  const [holidayName, setHolidayName] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadData = useCallback(async () => {
    setErrorMsg('');
    try {
      const [meRes, holRes, typeRes] = await Promise.all([getMyLeave({}), listHolidays({}), listLeaveTypes()]);
      setMyLeave(meRes.data);
      setHolidays(holRes.data?.holidays || []);
      setLeaveTypes(typeRes.data?.leaveTypes || []);
      if (canReview) {
        const now = new Date();
        const [teamRes, monRes] = await Promise.all([
          listTeamLeave({}),
          getMonthlyLeaveReport({ year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 }),
        ]);
        setTeamRequests(teamRes.data?.requests || []);
        setMonthly(monRes.data?.summary || []);
      }
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to load leave data.');
    }
  }, [canReview]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  const submitLeave = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    try {
      await applyLeaveRequest({
        leave_type_code: leaveCode,
        start_date: startDate,
        end_date: isHalfDay ? startDate : endDate || startDate,
        is_half_day: isHalfDay,
        half_day_slot: isHalfDay ? halfDaySlot : undefined,
        reason,
      });
      setStatusMsg('Leave application submitted.');
      setReason('');
      await loadData();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to apply for leave.');
    }
  };

  const handleDecision = async (leaveRequestId, decision) => {
    setErrorMsg('');
    setStatusMsg('');
    try {
      const note = decision === 'REJECTED' ? window.prompt('Enter rejection reason:') : 'Approved';
      if (decision === 'REJECTED' && !note) return;
      await decideLeaveRequest(leaveRequestId, { decision, review_note: note });
      setStatusMsg(`Leave request ${decision.toLowerCase()}.`);
      await loadData();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to update leave request.');
    }
  };

  const submitHoliday = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    try {
      await createHoliday({ holiday_date: holidayDate, name: holidayName, holiday_type: 'COMPANY' });
      setHolidayDate('');
      setHolidayName('');
      setStatusMsg('Company holiday added.');
      await loadData();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to create holiday.');
    }
  };

  return (
    <div className="cc-stack" style={{ gap: 16 }}>
      <div className="cc-page-header">
        <div>
          <h1 className="cc-page-title">Leave & Holidays</h1>
          <p className="cc-muted">Jan–Dec monthly accrued balances (CL: 6, SL: 6, EL: 12 w/ 12-day carry-forward cap, LOP).</p>
        </div>
        <div className="cc-row" style={{ gap: 8 }}>
          <button type="button" className={`cc-btn ${tab === 'my' ? 'cc-btn-primary' : 'cc-btn-secondary'} cc-btn-sm`} onClick={() => setTab('my')}>
            My Leave
          </button>
          {canReview && (
            <button type="button" className={`cc-btn ${tab === 'team' ? 'cc-btn-primary' : 'cc-btn-secondary'} cc-btn-sm`} onClick={() => setTab('team')}>
              Team Approvals
            </button>
          )}
          <button type="button" className={`cc-btn ${tab === 'holidays' ? 'cc-btn-primary' : 'cc-btn-secondary'} cc-btn-sm`} onClick={() => setTab('holidays')}>
            Holidays & Policy
          </button>
        </div>
      </div>

      {statusMsg && <div className="cc-alert cc-alert-success">{statusMsg}</div>}
      {errorMsg && <div className="cc-alert cc-alert-danger">{errorMsg}</div>}

      {tab === 'my' && (
        <div className="cc-stack" style={{ gap: 16 }}>
          <div className="cc-grid-4">
            {myLeave.balances.map((b) => (
              <div key={b.balance_id} className="cc-panel" style={{ padding: 14 }}>
                <div className="cc-muted" style={{ fontSize: '0.78rem' }}>{b.name} ({b.code})</div>
                <div style={{ fontSize: '1.35rem', fontWeight: 700, marginTop: 4 }}>
                  {b.allow_negative ? 'As required' : `${b.available_days} d`}
                </div>
                <div className="cc-muted" style={{ fontSize: '0.75rem', marginTop: 4 }}>
                  Accrued {b.accrued_days} · CF {b.carried_forward_days} · Used {b.used_days} · Pending {b.pending_days}
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={submitLeave} className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Apply for Leave</h3>
            <div className="cc-grid-4" style={{ gap: 12 }}>
              <label>
                Leave Type
                <select id="cc-leave-type" className="cc-input" value={leaveCode} onChange={(e) => setLeaveCode(e.target.value)}>
                  {leaveTypes.map((lt) => (
                    <option key={lt.code} value={lt.code}>{lt.name} ({lt.code})</option>
                  ))}
                </select>
              </label>
              <label>
                Start Date
                <input id="cc-leave-start" type="date" required className="cc-input" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              </label>
              <label>
                End Date
                <input id="cc-leave-end" type="date" disabled={isHalfDay} className="cc-input" value={isHalfDay ? startDate : endDate} onChange={(e) => setEndDate(e.target.value)} />
              </label>
              <label>
                Half Day
                <div className="cc-row" style={{ gap: 8, marginTop: 6 }}>
                  <input type="checkbox" checked={isHalfDay} onChange={(e) => setIsHalfDay(e.target.checked)} />
                  {isHalfDay && (
                    <select className="cc-input" value={halfDaySlot} onChange={(e) => setHalfDaySlot(e.target.value)}>
                      <option value="FIRST_HALF">First Half</option>
                      <option value="SECOND_HALF">Second Half</option>
                    </select>
                  )}
                </div>
              </label>
            </div>
            <label style={{ display: 'block', marginTop: 10 }}>
              Reason
              <input id="cc-leave-reason" required minLength={5} className="cc-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Provide leave reason..." />
            </label>
            <button id="cc-leave-submit" type="submit" className="cc-btn cc-btn-primary" style={{ marginTop: 12 }}>Submit Leave Request</button>
          </form>

          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>My Leave History</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Type</th>
                  <th>Dates</th>
                  <th>Days</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {myLeave.requests.map((r) => (
                  <tr key={r.leave_request_id}>
                    <td>{r.request_code}</td>
                    <td>{r.leave_type_code}</td>
                    <td>{String(r.start_date).slice(0, 10)} → {String(r.end_date).slice(0, 10)}</td>
                    <td>{r.days_count}</td>
                    <td>{r.status}</td>
                    <td>
                      {r.status === 'PENDING' && (
                        <button
                          type="button"
                          className="cc-btn cc-btn-secondary cc-btn-sm"
                          onClick={() => cancelLeaveRequest(r.leave_request_id, { reason: 'Cancelled by employee' }).then(loadData)}
                        >
                          Cancel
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

      {tab === 'team' && canReview && (
        <div className="cc-stack" style={{ gap: 16 }}>
          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Team Leave Queue</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Type</th>
                  <th>Dates</th>
                  <th>Days</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {teamRequests.map((r) => (
                  <tr key={r.leave_request_id}>
                    <td>{r.staff_name} ({r.staff_code})</td>
                    <td>{r.leave_type_code}</td>
                    <td>{String(r.start_date).slice(0, 10)} → {String(r.end_date).slice(0, 10)}</td>
                    <td>{r.days_count}</td>
                    <td>{r.status}</td>
                    <td>
                      {r.status === 'PENDING' && (
                        <div className="cc-row" style={{ gap: 6 }}>
                          <button type="button" className="cc-btn cc-btn-primary cc-btn-sm" onClick={() => handleDecision(r.leave_request_id, 'APPROVED')}>Approve</button>
                          <button type="button" className="cc-btn cc-btn-danger cc-btn-sm" onClick={() => handleDecision(r.leave_request_id, 'REJECTED')}>Reject</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Monthly Leave Report</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Approved Paid Days</th>
                  <th>Approved LOP Days</th>
                  <th>Pending Days</th>
                </tr>
              </thead>
              <tbody>
                {monthly.map((m) => (
                  <tr key={m.staff_id}>
                    <td>{m.name} ({m.staff_code})</td>
                    <td>{m.approved_paid_leave_days}</td>
                    <td>{m.approved_lop_days}</td>
                    <td>{m.pending_leave_days}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'holidays' && (
        <div className="cc-stack" style={{ gap: 16 }}>
          {canHolidays && (
            <form onSubmit={submitHoliday} className="cc-panel" style={{ padding: 16 }}>
              <h3 style={{ marginTop: 0 }}>Add Company Holiday (Owner)</h3>
              <div className="cc-row" style={{ gap: 10 }}>
                <input type="date" required className="cc-input" style={{ width: 180 }} value={holidayDate} onChange={(e) => setHolidayDate(e.target.value)} />
                <input required className="cc-input" placeholder="Holiday name" value={holidayName} onChange={(e) => setHolidayName(e.target.value)} />
                <button type="submit" className="cc-btn cc-btn-primary cc-btn-sm">Add Holiday</button>
              </div>
            </form>
          )}
          <div className="cc-panel" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0 }}>Company Holiday Calendar</h3>
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Holiday</th>
                  <th>Type</th>
                  {canHolidays && <th>Remove</th>}
                </tr>
              </thead>
              <tbody>
                {holidays.map((h) => (
                  <tr key={h.holiday_id}>
                    <td>{String(h.holiday_date).slice(0, 10)}</td>
                    <td>{h.name}</td>
                    <td>{h.holiday_type}</td>
                    {canHolidays && (
                      <td>
                        <button type="button" className="cc-btn cc-btn-danger cc-btn-sm" onClick={() => deleteHoliday(h.holiday_id).then(loadData)}>Remove</button>
                      </td>
                    )}
                  </tr>
                ))}
                {holidays.length === 0 && (
                  <tr><td colSpan={canHolidays ? 4 : 3} className="cc-muted">No holidays configured yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
