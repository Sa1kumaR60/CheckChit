import { useCallback, useEffect, useState } from 'react';
import {
  createFinanceBudgetDirect,
  decideBudgetRequest,
  listBudgetRequests,
  listDepartments,
  listFinanceBudgets,
  submitBudgetRequest,
} from '../api/platformApi';
import { useAuth } from '../context/AuthContext';

export default function FinanceBudgetsPage() {
  const { hasPermission } = useAuth();
  const isOwner = hasPermission('platform.finance.manage');
  const canSubmit = hasPermission('platform.finance.expense.submit');

  const [budgets, setBudgets] = useState([]);
  const [requests, setRequests] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [scopeType, setScopeType] = useState('DEPARTMENT');
  const [departmentId, setDepartmentId] = useState('');
  const [periodKey, setPeriodKey] = useState(new Date().toISOString().slice(0, 7));
  const [amountInr, setAmountInr] = useState('50000');
  const [perLimitInr, setPerLimitInr] = useState('10000');
  const [monLimitInr, setMonLimitInr] = useState('25000');
  const [justification, setJustification] = useState('');
  const [actorPassword, setActorPassword] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadData = useCallback(async () => {
    setErrorMsg('');
    try {
      const [bRes, rRes] = await Promise.all([listFinanceBudgets({}), listBudgetRequests()]);
      setBudgets(bRes.data?.budgets || []);
      setRequests(rRes.data?.requests || []);
      if (isOwner) {
        const dRes = await listDepartments();
        const depts = dRes.data?.departments || [];
        setDepartments(depts);
        if (depts.length && !departmentId) setDepartmentId(String(depts[0].department_id));
      }
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to load budgets.');
    }
  }, [isOwner, departmentId]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  const handleCreateBudget = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    try {
      await createFinanceBudgetDirect({
        scope_type: scopeType,
        department_id: scopeType === 'DEPARTMENT' ? Number(departmentId) : null,
        period_key: periodKey,
        allocated_amount_inr: Number(amountInr),
        delegated_limit_per_expense_inr: Number(perLimitInr),
        delegated_monthly_limit_inr: Number(monLimitInr),
        reason: justification || 'Initial monthly budget allocation',
        actorPassword,
      });
      setActorPassword('');
      setStatusMsg('Monthly budget created.');
      await loadData();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to create budget.');
    }
  };

  const handleSubmitIncrease = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    try {
      await submitBudgetRequest({
        scope_type: scopeType,
        department_id: scopeType === 'DEPARTMENT' && departmentId ? Number(departmentId) : undefined,
        period_key: periodKey,
        request_type: 'INCREASE',
        requested_amount_inr: Number(amountInr),
        justification,
      });
      setStatusMsg('Budget increase request submitted.');
      setJustification('');
      await loadData();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to submit budget request.');
    }
  };

  return (
    <div className="cc-stack" style={{ gap: 16 }}>
      <div className="cc-page-header">
        <div>
          <h1 className="cc-page-title">Monthly Budgets & Delegated Limits</h1>
          <p className="cc-muted">April–March financial year. Overspending is hard-blocked until Owner approves a budget increase.</p>
        </div>
      </div>

      {statusMsg && <div className="cc-alert cc-alert-success">{statusMsg}</div>}
      {errorMsg && <div className="cc-alert cc-alert-danger">{errorMsg}</div>}

      {isOwner && (
        <form onSubmit={handleCreateBudget} className="cc-panel" style={{ padding: 16 }}>
          <h3 style={{ marginTop: 0 }}>Create Monthly Budget (Owner)</h3>
          <div className="cc-grid-4" style={{ gap: 10 }}>
            <label>
              Scope
              <select id="cc-fin-bgt-scope" className="cc-input" value={scopeType} onChange={(e) => setScopeType(e.target.value)}>
                <option value="DEPARTMENT">Department</option>
                <option value="COMPANY_WIDE">Company-Wide</option>
              </select>
            </label>
            {scopeType === 'DEPARTMENT' && (
              <label>
                Department
                <select id="cc-fin-bgt-dept" className="cc-input" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                  {departments.map((d) => (
                    <option key={d.department_id} value={d.department_id}>{d.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Period (YYYY-MM)
              <input id="cc-fin-bgt-period" type="month" required className="cc-input" value={periodKey} onChange={(e) => setPeriodKey(e.target.value)} />
            </label>
            <label>
              Allocated (INR)
              <input id="cc-fin-bgt-amt" type="number" min={0} required className="cc-input" value={amountInr} onChange={(e) => setAmountInr(e.target.value)} />
            </label>
            {scopeType === 'DEPARTMENT' && (
              <>
                <label>
                  Per-Expense Limit
                  <input id="cc-fin-bgt-per" type="number" min={0} className="cc-input" value={perLimitInr} onChange={(e) => setPerLimitInr(e.target.value)} />
                </label>
                <label>
                  Shared Monthly Limit
                  <input id="cc-fin-bgt-mon" type="number" min={0} className="cc-input" value={monLimitInr} onChange={(e) => setMonLimitInr(e.target.value)} />
                </label>
              </>
            )}
            <label>
              Confirm Password
              <input id="cc-fin-bgt-pwd" type="password" required className="cc-input" value={actorPassword} onChange={(e) => setActorPassword(e.target.value)} placeholder="Owner password" />
            </label>
          </div>
          <button id="cc-fin-bgt-create" type="submit" className="cc-btn cc-btn-primary cc-btn-sm" style={{ marginTop: 10 }}>
            Create Monthly Budget
          </button>
        </form>
      )}

      {canSubmit && !isOwner && (
        <form onSubmit={handleSubmitIncrease} className="cc-panel" style={{ padding: 16 }}>
          <h3 style={{ marginTop: 0 }}>Request Budget Increase</h3>
          <div className="cc-row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <input type="month" required className="cc-input" style={{ width: 160 }} value={periodKey} onChange={(e) => setPeriodKey(e.target.value)} />
            <input type="number" min={1} required className="cc-input" style={{ width: 160 }} value={amountInr} onChange={(e) => setAmountInr(e.target.value)} placeholder="Additional INR" />
            <input required minLength={10} className="cc-input" style={{ flex: 1 }} value={justification} onChange={(e) => setJustification(e.target.value)} placeholder="Mandatory increase justification..." />
            <button type="submit" className="cc-btn cc-btn-primary cc-btn-sm">Submit Increase Request</button>
          </div>
        </form>
      )}

      <div className="cc-panel" style={{ padding: 16 }}>
        <h3 style={{ marginTop: 0 }}>Active Budgets</h3>
        <table className="cc-table">
          <thead>
            <tr>
              <th>Scope / Dept</th>
              <th>Period (FY)</th>
              <th>Allocated</th>
              <th>Committed</th>
              <th>Paid</th>
              <th>Remaining</th>
              <th>Delegated Limits (Per / Mon)</th>
            </tr>
          </thead>
          <tbody>
            {budgets.map((b) => (
              <tr key={b.budget_id}>
                <td>{b.scope_type === 'COMPANY_WIDE' ? 'Company-Wide' : b.department_name}</td>
                <td>{b.period_key} ({b.fiscal_year})</td>
                <td>₹{b.allocated_amount_inr}</td>
                <td>₹{b.committed_amount_inr}</td>
                <td>₹{b.paid_amount_inr}</td>
                <td>₹{b.remaining_amount_inr}</td>
                <td>₹{b.delegated_limit_per_expense_inr} / ₹{b.delegated_monthly_limit_inr}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="cc-panel" style={{ padding: 16 }}>
        <h3 style={{ marginTop: 0 }}>Budget Requests</h3>
        <table className="cc-table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Type</th>
              <th>Period</th>
              <th>Requested INR</th>
              <th>Status</th>
              {isOwner && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {requests.map((r) => (
              <tr key={r.budget_request_id}>
                <td>{r.request_code}</td>
                <td>{r.request_type}</td>
                <td>{r.period_key}</td>
                <td>₹{r.requested_amount_inr}</td>
                <td>{r.status}</td>
                {isOwner && (
                  <td>
                    {r.status === 'PENDING_OWNER' && (
                      <div className="cc-row" style={{ gap: 6 }}>
                        <button type="button" className="cc-btn cc-btn-primary cc-btn-sm" onClick={() => { const pwd = window.prompt('Confirm password to approve budget request:'); if (pwd) decideBudgetRequest(r.budget_request_id, { decision: 'APPROVED', decision_note: 'Approved by Owner', actorPassword: pwd }).then(loadData).catch((err) => setErrorMsg(err?.response?.data?.message || 'Approval failed')); }}>Approve</button>
                        <button type="button" className="cc-btn cc-btn-danger cc-btn-sm" onClick={() => { const pwd = window.prompt('Confirm password to reject budget request:'); if (pwd) decideBudgetRequest(r.budget_request_id, { decision: 'REJECTED', decision_note: 'Rejected by Owner', actorPassword: pwd }).then(loadData).catch((err) => setErrorMsg(err?.response?.data?.message || 'Rejection failed')); }}>Reject</button>
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
