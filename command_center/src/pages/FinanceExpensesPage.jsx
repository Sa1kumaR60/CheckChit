import { useCallback, useEffect, useState } from 'react';
import {
  cancelFinanceExpense,
  decideFinanceExpense,
  listFinanceExpenses,
  processExpensePayment,
  submitFinanceExpense,
} from '../api/platformApi';
import { useAuth } from '../context/AuthContext';

export default function FinanceExpensesPage() {
  const { hasPermission } = useAuth();
  const isOwner = hasPermission('platform.finance.manage');
  const canSubmit = hasPermission('platform.finance.expense.submit');
  const canApprove = hasPermission('platform.finance.expense.approve_delegated') || isOwner;
  const canProcess = hasPermission('platform.finance.payment.process') || isOwner;

  const [expenses, setExpenses] = useState([]);
  const [salaryAgg, setSalaryAgg] = useState(null);
  const [scopeType, setScopeType] = useState('DEPARTMENT');
  const [category, setCategory] = useState('OPERATIONAL');
  const [title, setTitle] = useState('');
  const [amountInr, setAmountInr] = useState('2500');
  const [invoiceRef, setInvoiceRef] = useState('');
  const [description, setDescription] = useState('');
  const [payTarget, setPayTarget] = useState(null);
  const [payAmount, setPayAmount] = useState('');
  const [payRef, setPayRef] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadData = useCallback(async () => {
    setErrorMsg('');
    try {
      const res = await listFinanceExpenses({});
      setExpenses(res.data?.expenses || []);
      setSalaryAgg(res.data?.departmentSalaryAggregate || null);
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to load expenses.');
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    try {
      await submitFinanceExpense({
        scope_type: scopeType,
        expense_category: category,
        title,
        amount_inr: Number(amountInr),
        invoice_reference: invoiceRef || undefined,
        evidence_exception_reason: !invoiceRef ? 'Invoice pending upload' : undefined,
        description,
      });
      setTitle('');
      setInvoiceRef('');
      setDescription('');
      setStatusMsg('Expense submitted.');
      await loadData();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to submit expense.');
    }
  };

  const handlePay = async (e) => {
    e.preventDefault();
    if (!payTarget) return;
    setErrorMsg('');
    setStatusMsg('');
    try {
      const pwd = window.prompt('Confirm password to process payment:');
      if (!pwd) return;
      await processExpensePayment(payTarget.expense_id, {
        amount_inr: Number(payAmount),
        payment_method: 'BANK_TRANSFER',
        payment_reference: payRef,
        evidence_reference_confirmed: true,
        actorPassword: pwd,
      });
      setPayTarget(null);
      setPayAmount('');
      setPayRef('');
      setStatusMsg('Payment processed and recorded.');
      await loadData();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Payment failed.');
    }
  };

  return (
    <div className="cc-stack" style={{ gap: 16 }}>
      <div className="cc-page-header">
        <div>
          <h1 className="cc-page-title">Company Expenses & Payments</h1>
          <p className="cc-muted">Separated approval and payment state machines. Rejected records remain preserved; paid expenses require refund/reversal.</p>
        </div>
      </div>

      {statusMsg && <div className="cc-alert cc-alert-success">{statusMsg}</div>}
      {errorMsg && <div className="cc-alert cc-alert-danger">{errorMsg}</div>}

      {salaryAgg && (
        <div className="cc-alert cc-alert-info">
          Department Aggregate Salary Spend (Individual salaries hidden): Approved ₹{salaryAgg.approved_salary_total_inr} · Paid ₹{salaryAgg.paid_salary_total_inr}
        </div>
      )}

      {canSubmit && (
        <form onSubmit={handleSubmit} className="cc-panel" style={{ padding: 16 }}>
          <h3 style={{ marginTop: 0 }}>Submit Expense</h3>
          <div className="cc-grid-4" style={{ gap: 10 }}>
            <label>
              Scope
              <select className="cc-input" value={scopeType} onChange={(e) => setScopeType(e.target.value)}>
                <option value="DEPARTMENT">Department</option>
                <option value="COMPANY_WIDE">Company-Wide</option>
              </select>
            </label>
            <label>
              Category
              <select className="cc-input" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="OPERATIONAL">Operational</option>
                <option value="VENDOR_PAYMENT">Vendor Payment</option>
                <option value="WEBSITE_DOMAIN_HOSTING">Website/Domain/Hosting</option>
                <option value="MAINTENANCE_INFRA">Maintenance/Infra</option>
                <option value="OTHER">Other</option>
              </select>
            </label>
            <label>
              Title
              <input id="cc-fin-exp-title" required minLength={3} className="cc-input" value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              Amount (INR)
              <input id="cc-fin-exp-amt" type="number" min={1} required className="cc-input" value={amountInr} onChange={(e) => setAmountInr(e.target.value)} />
            </label>
          </div>
          <div className="cc-row" style={{ gap: 10, marginTop: 10 }}>
            <input id="cc-fin-exp-inv" className="cc-input" style={{ width: 220 }} value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} placeholder="Invoice/Bill Ref" />
            <input id="cc-fin-exp-desc" required minLength={5} className="cc-input" style={{ flex: 1 }} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Expense description..." />
            <button id="cc-fin-exp-submit" type="submit" className="cc-btn cc-btn-primary cc-btn-sm">Submit Expense</button>
          </div>
        </form>
      )}

      {payTarget && (
        <form onSubmit={handlePay} className="cc-panel" style={{ padding: 16 }}>
          <h4 style={{ marginTop: 0 }}>Process Payment for {payTarget.expense_code}</h4>
          <div className="cc-row" style={{ gap: 10 }}>
            <input type="number" min={1} required className="cc-input" style={{ width: 160 }} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} placeholder="Amount INR" />
            <input required className="cc-input" style={{ flex: 1 }} value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="Bank/UPI transaction reference" />
            <button type="submit" className="cc-btn cc-btn-primary cc-btn-sm">Record Payment</button>
            <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => setPayTarget(null)}>Cancel</button>
          </div>
        </form>
      )}

      <div className="cc-panel" style={{ padding: 16 }}>
        <h3 style={{ marginTop: 0 }}>Expense Ledger</h3>
        <table className="cc-table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Title / Category</th>
              <th>Amount / Paid</th>
              <th>Approval</th>
              <th>Payment</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {expenses.map((e) => (
              <tr key={e.expense_id}>
                <td>{e.expense_code}</td>
                <td>{e.title || e.target_staff_name} ({e.expense_category})</td>
                <td>₹{e.amount_inr} / ₹{e.paid_total_inr}</td>
                <td>{e.approval_status}</td>
                <td>{e.payment_status}</td>
                <td>
                  <div className="cc-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {canApprove && ['PENDING_MANAGER', 'PENDING_OWNER', 'PENDING_INDEPENDENT_OWNER'].includes(e.approval_status) && (
                      <>
                        <button type="button" className="cc-btn cc-btn-primary cc-btn-sm" onClick={() => { const pwd = window.prompt('Confirm password to approve expense:'); if (pwd) decideFinanceExpense(e.expense_id, { decision: 'APPROVED', note: 'Approved', actorPassword: pwd }).then(loadData).catch((err) => setErrorMsg(err?.response?.data?.message || 'Denied')); }}>Approve</button>
                        <button type="button" className="cc-btn cc-btn-danger cc-btn-sm" onClick={() => { const pwd = window.prompt('Confirm password to reject expense:'); if (pwd) decideFinanceExpense(e.expense_id, { decision: 'REJECTED', note: 'Rejected after review', actorPassword: pwd }).then(loadData).catch((err) => setErrorMsg(err?.response?.data?.message || 'Denied')); }}>Reject</button>
                      </>
                    )}
                    {canProcess && e.approval_status === 'APPROVED' && ['UNPAID', 'PARTIALLY_PAID'].includes(e.payment_status) && (
                      <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => { setPayTarget(e); setPayAmount(String(Number(e.amount_inr) - Number(e.paid_total_inr))); }}>Pay</button>
                    )}
                    {e.payment_status === 'UNPAID' && ['APPROVED', 'PENDING_MANAGER', 'PENDING_OWNER'].includes(e.approval_status) && (
                      <button type="button" className="cc-btn cc-btn-danger cc-btn-sm" onClick={() => cancelFinanceExpense(e.expense_id, { reason: 'Cancelled before payment' }).then(loadData).catch((err) => setErrorMsg(err?.response?.data?.message || 'Denied'))}>Cancel</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
