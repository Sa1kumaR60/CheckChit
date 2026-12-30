import { useCallback, useEffect, useState } from 'react';
import {
  acknowledgeFinanceAlert,
  createFinanceVendor,
  createRecurringTemplate,
  createVendorCredit,
  generateRecurringExpenses,
  listFinanceAlerts,
  listFinanceAuthorizations,
  listFinanceVendors,
  listStaffCompensation,
  resolveFinanceAlert,
  updateFinanceAlertRule,
  upsertFinanceAuthorization,
  upsertStaffCompensation,
} from '../api/platformApi';
import { useAuth } from '../context/AuthContext';

const inr = (v) => `₹${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function FinanceSettingsPage() {
  const { staff, hasPermission } = useAuth();
  const isOwner = staff?.role_key === 'PLATFORM_OWNER';
  const canManage = hasPermission('platform.finance.manage');
  const canSubmitExpense = hasPermission('platform.finance.expense.submit') || canManage;

  const [alerts, setAlerts] = useState([]);
  const [rules, setRules] = useState([]);
  const [authorizations, setAuthorizations] = useState([]);
  const [authEvents, setAuthEvents] = useState([]);
  const [compHistory, setCompHistory] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [credits, setCredits] = useState([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const [authForm, setAuthForm] = useState({
    staff_id: '',
    processing_limit_inr: '25000',
    status: 'ACTIVE',
    can_initiate_reversals: false,
    reason: '',
  });
  const [compForm, setCompForm] = useState({
    staff_id: '',
    compensation_basis: 'MONTHLY',
    amount_inr: '',
    effective_from: new Date().toISOString().slice(0, 10),
    approval_note: '',
  });
  const [vendorForm, setVendorForm] = useState({ name: '', category: 'CLOUD_HOSTING', contact_email: '' });
  const [creditForm, setCreditForm] = useState({ vendor_id: '', original_expense_id: '', credit_amount_inr: '', reason: '' });
  const [recurringForm, setRecurringForm] = useState({
    title: '',
    expense_category: 'WEBSITE_DOMAIN_HOSTING',
    expected_amount_inr: '',
    next_run_date: new Date().toISOString().slice(0, 10),
    description: '',
  });

  const loadAll = useCallback(async () => {
    setErrorMsg('');
    try {
      const requests = [listFinanceAlerts(), listFinanceVendors()];
      if (canManage) requests.push(listFinanceAuthorizations());
      if (isOwner) requests.push(listStaffCompensation());

      const [alertRes, vendorRes, authRes, compRes] = await Promise.all(requests);
      setAlerts(alertRes.data?.alerts || []);
      setRules(alertRes.data?.rules || []);
      setVendors(vendorRes.data?.vendors || []);
      setCredits(vendorRes.data?.credits || []);
      if (authRes) {
        setAuthorizations(authRes.data?.authorizations || []);
        setAuthEvents(authRes.data?.events || []);
      }
      if (compRes) {
        setCompHistory(compRes.data?.compensationHistory || []);
      }
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to load finance settings.');
    }
  }, [canManage, isOwner]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadAll();
    });
    return () => {
      active = false;
    };
  }, [loadAll]);

  const handleAckAlert = async (alertId) => {
    const note = window.prompt('Acknowledgement note (optional):') || '';
    try {
      await acknowledgeFinanceAlert(alertId, { note });
      setSuccessMsg('Alert acknowledged.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to acknowledge alert.');
    }
  };

  const handleResolveAlert = async (alertId) => {
    const reason = window.prompt('Mandatory resolution reason (min 5 chars):');
    if (!reason) return;
    const pwd = window.prompt('Confirm password to resolve alert:');
    if (!pwd) return;
    try {
      await resolveFinanceAlert(alertId, { resolution_reason: reason, actorPassword: pwd });
      setSuccessMsg('Alert resolved.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to resolve alert.');
    }
  };

  const handleToggleRule = async (rule) => {
    const pwd = window.prompt('Confirm password to update alert rule:');
    if (!pwd) return;
    try {
      await updateFinanceAlertRule(rule.rule_key, {
        threshold_amount_inr: rule.threshold_amount_inr,
        threshold_count: rule.threshold_count,
        is_enabled: !rule.is_enabled,
        actorPassword: pwd,
      });
      setSuccessMsg(`Alert rule ${rule.rule_key} updated.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to update alert rule.');
    }
  };

  const handleSaveAuth = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const pwd = window.prompt('Confirm password to save finance authorization:');
      if (!pwd) return;
      await upsertFinanceAuthorization(authForm.staff_id, {
        processing_limit_inr: Number(authForm.processing_limit_inr),
        status: authForm.status,
        can_initiate_reversals: authForm.can_initiate_reversals,
        reason: authForm.reason,
        actorPassword: pwd,
      });
      setAuthForm((prev) => ({ ...prev, staff_id: '', reason: '' }));
      setSuccessMsg('Finance employee authorization updated.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to update finance authorization.');
    }
  };

  const handleSaveComp = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const pwd = window.prompt('Confirm password to record staff compensation:');
      if (!pwd) return;
      await upsertStaffCompensation(compForm.staff_id, {
        compensation_basis: compForm.compensation_basis,
        amount_inr: Number(compForm.amount_inr),
        effective_from: compForm.effective_from,
        approval_note: compForm.approval_note,
        actorPassword: pwd,
      });
      setCompForm((prev) => ({ ...prev, staff_id: '', amount_inr: '', approval_note: '' }));
      setSuccessMsg('Staff compensation recorded.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to record compensation.');
    }
  };

  const handleCreateVendor = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      await createFinanceVendor(vendorForm);
      setVendorForm({ name: '', category: 'CLOUD_HOSTING', contact_email: '' });
      setSuccessMsg('Vendor created.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to create vendor.');
    }
  };

  const handleCreateCredit = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      await createVendorCredit({
        vendor_id: Number(creditForm.vendor_id),
        original_expense_id: Number(creditForm.original_expense_id),
        credit_amount_inr: Number(creditForm.credit_amount_inr),
        reason: creditForm.reason,
      });
      setCreditForm({ vendor_id: '', original_expense_id: '', credit_amount_inr: '', reason: '' });
      setSuccessMsg('Vendor credit created.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to create vendor credit.');
    }
  };

  const handleCreateRecurring = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      await createRecurringTemplate({
        ...recurringForm,
        expected_amount_inr: Number(recurringForm.expected_amount_inr),
      });
      setRecurringForm((prev) => ({ ...prev, title: '', expected_amount_inr: '', description: '' }));
      setSuccessMsg('Recurring template created.');
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to create recurring template.');
    }
  };

  const handleGenerateRecurring = async () => {
    const period = window.prompt('Period key (YYYY-MM) to generate drafts:', new Date().toISOString().slice(0, 7));
    if (!period) return;
    setErrorMsg('');
    try {
      const res = await generateRecurringExpenses({ period_key: period });
      setSuccessMsg(`Generated ${res.data?.created_count || 0} drafts for ${period} (skipped ${res.data?.skipped_count || 0} existing).`);
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to generate recurring drafts.');
    }
  };

  return (
    <div className="cc-stack" style={{ gap: 16 }}>
      <div className="cc-page-header">
        <div>
          <h1 className="cc-page-title">Finance Settings, Alerts & Governance</h1>
          <p className="cc-muted">Risk alerts (`OPEN` → `ACKNOWLEDGED` → `RESOLVED`), Finance processor authorizations, Owner-only staff compensation, vendors, and recurring templates.</p>
        </div>
        {canManage && (
          <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={handleGenerateRecurring}>
            Generate Monthly Recurring Drafts
          </button>
        )}
      </div>

      {errorMsg && <div className="cc-alert cc-alert-danger">{errorMsg}</div>}
      {successMsg && <div className="cc-alert cc-alert-success">{successMsg}</div>}

      <div className="cc-panel">
        <h2 className="cc-section-title">Finance Risk Alerts</h2>
        <div className="cc-table-wrap">
          <table className="cc-table">
            <thead>
              <tr>
                <th>ID / Rule</th>
                <th>Severity</th>
                <th>Summary</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {alerts.length === 0 ? (
                <tr><td colSpan={5} className="cc-muted">No finance risk alerts recorded.</td></tr>
              ) : (
                alerts.map((a) => (
                  <tr key={a.alert_id}>
                    <td>#{a.alert_id} · {a.rule_key}</td>
                    <td><span className={`cc-pill ${a.severity === 'CRITICAL' ? 'cc-pill-danger' : 'cc-pill-warning'}`}>{a.severity}</span></td>
                    <td>{a.summary}</td>
                    <td>{a.status}</td>
                    <td className="cc-row" style={{ gap: 6 }}>
                      {canManage && a.status === 'OPEN' && (
                        <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleAckAlert(a.alert_id)}>
                          Acknowledge
                        </button>
                      )}
                      {canManage && ['OPEN', 'ACKNOWLEDGED'].includes(a.status) && (
                        <button type="button" className="cc-btn cc-btn-primary cc-btn-sm" onClick={() => handleResolveAlert(a.alert_id)}>
                          Resolve
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {canManage && (
        <div className="cc-panel">
          <h2 className="cc-section-title">Configurable Alert Rules</h2>
          <div className="cc-table-wrap">
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Rule Key</th>
                  <th>Severity</th>
                  <th>Amount Threshold</th>
                  <th>Count Threshold</th>
                  <th>Enabled</th>
                  <th>Toggle</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((r) => (
                  <tr key={r.rule_id}>
                    <td>{r.rule_key}</td>
                    <td>{r.severity}</td>
                    <td>{r.threshold_amount_inr ? inr(r.threshold_amount_inr) : '-'}</td>
                    <td>{r.threshold_count ?? '-'}</td>
                    <td>{r.is_enabled ? 'Yes' : 'No'}</td>
                    <td>
                      <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleToggleRule(r)}>
                        {r.is_enabled ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {canManage && (
        <div className="cc-grid-2">
          <form className="cc-panel cc-stack" style={{ gap: 10 }} onSubmit={handleSaveAuth}>
            <h2 className="cc-section-title">Finance Processor Authorization</h2>
            <div className="cc-grid-3">
              <input type="number" className="cc-input" placeholder="Staff ID" value={authForm.staff_id} onChange={(e) => setAuthForm({ ...authForm, staff_id: e.target.value })} required />
              <input type="number" step="0.01" className="cc-input" placeholder="Processing Limit INR" value={authForm.processing_limit_inr} onChange={(e) => setAuthForm({ ...authForm, processing_limit_inr: e.target.value })} required />
              <select className="cc-select" value={authForm.status} onChange={(e) => setAuthForm({ ...authForm, status: e.target.value })}>
                <option value="ACTIVE">ACTIVE</option>
                <option value="SUSPENDED">SUSPENDED</option>
                <option value="REVOKED">REVOKED</option>
              </select>
            </div>
            <label className="cc-row" style={{ gap: 8 }}>
              <input type="checkbox" checked={authForm.can_initiate_reversals} onChange={(e) => setAuthForm({ ...authForm, can_initiate_reversals: e.target.checked })} />
              <span>Can initiate payment reversals</span>
            </label>
            <input className="cc-input" placeholder="Audit reason (min 5 chars)" value={authForm.reason} onChange={(e) => setAuthForm({ ...authForm, reason: e.target.value })} required />
            <button type="submit" className="cc-btn cc-btn-primary cc-btn-sm">Save Authorization</button>
          </form>

          <div className="cc-panel">
            <h2 className="cc-section-title">Active & Historical Authorizations ({authorizations.length})</h2>
            <div className="cc-stack" style={{ gap: 6 }}>
              {authorizations.map((a) => (
                <div key={a.auth_id} className="cc-muted" style={{ fontSize: '0.84rem' }}>
                  Staff #{a.staff_id} ({a.staff_name}) · {a.status} · Limit {inr(a.processing_limit_inr)} · Reversals: {a.can_initiate_reversals ? 'Yes' : 'No'}
                </div>
              ))}
              {authEvents.slice(0, 5).map((ev) => (
                <div key={ev.event_id} className="cc-muted" style={{ fontSize: '0.8rem' }}>
                  Event #{ev.event_id}: {ev.event_type} for {ev.staff_name} by {ev.actor_name}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {isOwner && (
        <div className="cc-grid-2">
          <form className="cc-panel cc-stack" style={{ gap: 10 }} onSubmit={handleSaveComp}>
            <h2 className="cc-section-title">Owner-Only Staff Compensation</h2>
            <div className="cc-grid-2">
              <input type="number" className="cc-input" placeholder="Staff ID" value={compForm.staff_id} onChange={(e) => setCompForm({ ...compForm, staff_id: e.target.value })} required />
              <select className="cc-select" value={compForm.compensation_basis} onChange={(e) => setCompForm({ ...compForm, compensation_basis: e.target.value })}>
                <option value="MONTHLY">MONTHLY</option>
                <option value="ANNUAL_CTC">ANNUAL_CTC</option>
                <option value="HOURLY">HOURLY</option>
                <option value="PER_PROJECT">PER_PROJECT</option>
              </select>
            </div>
            <div className="cc-grid-2">
              <input type="number" step="0.01" className="cc-input" placeholder="Amount INR" value={compForm.amount_inr} onChange={(e) => setCompForm({ ...compForm, amount_inr: e.target.value })} required />
              <input type="date" className="cc-input" value={compForm.effective_from} onChange={(e) => setCompForm({ ...compForm, effective_from: e.target.value })} required />
            </div>
            <input className="cc-input" placeholder="Owner approval note (min 5 chars)" value={compForm.approval_note} onChange={(e) => setCompForm({ ...compForm, approval_note: e.target.value })} required />
            <button type="submit" className="cc-btn cc-btn-primary cc-btn-sm">Record Compensation Revision</button>
          </form>

          <div className="cc-panel">
            <h2 className="cc-section-title">Compensation History (Confidential)</h2>
            <div className="cc-stack" style={{ gap: 6 }}>
              {compHistory.slice(0, 8).map((c) => (
                <div key={c.comp_id} className="cc-muted" style={{ fontSize: '0.84rem' }}>
                  {c.staff_name} (#{c.staff_id}) · {c.compensation_basis} {inr(c.amount_inr)} · {String(c.effective_from).slice(0, 10)} → {c.effective_to ? String(c.effective_to).slice(0, 10) : 'Current'}
                </div>
              ))}
              {compHistory.length === 0 && <div className="cc-muted">No compensation history recorded.</div>}
            </div>
          </div>
        </div>
      )}

      {canSubmitExpense && (
        <div className="cc-grid-2">
          <form className="cc-panel cc-stack" style={{ gap: 10 }} onSubmit={handleCreateVendor}>
            <h2 className="cc-section-title">Create Vendor ({vendors.length})</h2>
            <input className="cc-input" placeholder="Vendor Name" value={vendorForm.name} onChange={(e) => setVendorForm({ ...vendorForm, name: e.target.value })} required />
            <div className="cc-grid-2">
              <input className="cc-input" placeholder="Category" value={vendorForm.category} onChange={(e) => setVendorForm({ ...vendorForm, category: e.target.value })} required />
              <input className="cc-input" placeholder="Contact Email" value={vendorForm.contact_email} onChange={(e) => setVendorForm({ ...vendorForm, contact_email: e.target.value })} />
            </div>
            <button type="submit" className="cc-btn cc-btn-secondary cc-btn-sm">Add Vendor</button>
          </form>

          <form className="cc-panel cc-stack" style={{ gap: 10 }} onSubmit={handleCreateCredit}>
            <h2 className="cc-section-title">Record Vendor Credit ({credits.length})</h2>
            <div className="cc-grid-3">
              <input type="number" className="cc-input" placeholder="Vendor ID" value={creditForm.vendor_id} onChange={(e) => setCreditForm({ ...creditForm, vendor_id: e.target.value })} required />
              <input type="number" className="cc-input" placeholder="Expense ID" value={creditForm.original_expense_id} onChange={(e) => setCreditForm({ ...creditForm, original_expense_id: e.target.value })} required />
              <input type="number" step="0.01" className="cc-input" placeholder="Credit Amount INR" value={creditForm.credit_amount_inr} onChange={(e) => setCreditForm({ ...creditForm, credit_amount_inr: e.target.value })} required />
            </div>
            <input className="cc-input" placeholder="Credit reason" value={creditForm.reason} onChange={(e) => setCreditForm({ ...creditForm, reason: e.target.value })} required />
            <button type="submit" className="cc-btn cc-btn-secondary cc-btn-sm">Create Vendor Credit</button>
          </form>
        </div>
      )}

      {canSubmitExpense && (
        <form className="cc-panel cc-stack" style={{ gap: 10 }} onSubmit={handleCreateRecurring}>
          <h2 className="cc-section-title">Create Recurring Expense Template</h2>
          <div className="cc-grid-4">
            <input className="cc-input" placeholder="Template Title" value={recurringForm.title} onChange={(e) => setRecurringForm({ ...recurringForm, title: e.target.value })} required />
            <select className="cc-select" value={recurringForm.expense_category} onChange={(e) => setRecurringForm({ ...recurringForm, expense_category: e.target.value })}>
              <option value="WEBSITE_DOMAIN_HOSTING">WEBSITE_DOMAIN_HOSTING</option>
              <option value="MAINTENANCE_INFRA">MAINTENANCE_INFRA</option>
              <option value="VENDOR_PAYMENT">VENDOR_PAYMENT</option>
              <option value="OPERATIONAL">OPERATIONAL</option>
              <option value="OTHER">OTHER</option>
            </select>
            <input type="number" step="0.01" className="cc-input" placeholder="Expected INR" value={recurringForm.expected_amount_inr} onChange={(e) => setRecurringForm({ ...recurringForm, expected_amount_inr: e.target.value })} required />
            <input type="date" className="cc-input" value={recurringForm.next_run_date} onChange={(e) => setRecurringForm({ ...recurringForm, next_run_date: e.target.value })} required />
          </div>
          <input className="cc-input" placeholder="Description (min 3 chars)" value={recurringForm.description} onChange={(e) => setRecurringForm({ ...recurringForm, description: e.target.value })} required />
          <button type="submit" className="cc-btn cc-btn-secondary cc-btn-sm">Create Recurring Template</button>
        </form>
      )}
    </div>
  );
}
