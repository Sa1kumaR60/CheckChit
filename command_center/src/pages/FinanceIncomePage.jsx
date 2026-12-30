import { useCallback, useEffect, useState } from 'react';
import {
  decideDiscrepancyResolution,
  listCompanyIncome,
  listIncomeDiscrepancies,
  proposeDiscrepancyResolution,
  recordIncomeRefundAdjustment,
  recordManualIncome,
  syncSubscriptionIncome,
} from '../api/platformApi';
import { useAuth } from '../context/AuthContext';

const inr = (v) => `₹${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function FinanceIncomePage() {
  const { hasPermission } = useAuth();
  const canManageIncome = hasPermission('platform.finance.reconcile') || hasPermission('platform.finance.manage');
  const canApprove = hasPermission('platform.finance.manage');

  const [periodKey, setPeriodKey] = useState('');
  const [incomeClass, setIncomeClass] = useState('');
  const [incomeRows, setIncomeRows] = useState([]);
  const [adjustments, setAdjustments] = useState([]);
  const [discrepancies, setDiscrepancies] = useState([]);
  const [runs, setRuns] = useState([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const [manualForm, setManualForm] = useState({
    source_type: 'OTHER_OPERATING',
    period_key: new Date().toISOString().slice(0, 7),
    gross_amount_inr: '',
    gateway_fee_inr: '0',
    source_payment_ref: '',
    notes: '',
  });
  const [refundForm, setRefundForm] = useState({
    income_id: '',
    adjustment_type: 'PARTIAL_REFUND',
    adjustment_amount_inr: '',
    provider_refund_ref: '',
    reason: '',
  });

  const loadAll = useCallback(async () => {
    setErrorMsg('');
    try {
      const [incRes, discRes] = await Promise.all([
        listCompanyIncome({
          ...(periodKey ? { period_key: periodKey } : {}),
          ...(incomeClass ? { income_class: incomeClass } : {}),
        }),
        listIncomeDiscrepancies(),
      ]);
      setIncomeRows(incRes.data?.income || []);
      setAdjustments(incRes.data?.adjustments || []);
      setDiscrepancies(discRes.data?.discrepancies || []);
      setRuns(discRes.data?.runs || []);
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to load company income and reconciliation data.');
    }
  }, [periodKey, incomeClass]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadAll();
    });
    return () => {
      active = false;
    };
  }, [loadAll]);

  const handleSyncSubscriptions = async () => {
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await syncSubscriptionIncome();
      const d = res.data || {};
      setSuccessMsg(`Subscription sync completed: ${d.synced_count || 0} newly synced, ${d.matched_count || 0} matched, ${d.discrepancy_count || 0} discrepancies flagged.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Subscription sync failed.');
    }
  };

  const handleManualIncome = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const pwd = window.prompt('Confirm password to record company income:');
      if (!pwd) return;
      await recordManualIncome({
        ...manualForm,
        gross_amount_inr: Number(manualForm.gross_amount_inr),
        gateway_fee_inr: Number(manualForm.gateway_fee_inr || 0),
        actorPassword: pwd,
      });
      setManualForm((prev) => ({ ...prev, gross_amount_inr: '', source_payment_ref: '', notes: '' }));
      setSuccessMsg('Company income recorded.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to record manual income.');
    }
  };

  const handleRefundAdjustment = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const pwd = window.prompt('Confirm password to record refund adjustment:');
      if (!pwd) return;
      await recordIncomeRefundAdjustment(refundForm.income_id, {
        adjustment_type: refundForm.adjustment_type,
        adjustment_amount_inr: Number(refundForm.adjustment_amount_inr),
        provider_refund_ref: refundForm.provider_refund_ref,
        reason: refundForm.reason,
        actorPassword: pwd,
      });
      setRefundForm({ income_id: '', adjustment_type: 'PARTIAL_REFUND', adjustment_amount_inr: '', provider_refund_ref: '', reason: '' });
      setSuccessMsg('Refund/reversal adjustment recorded without overwriting original income.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to record refund adjustment.');
    }
  };

  const handleProposeDiscrepancy = async (id) => {
    const proposed = window.prompt('Enter proposed reconciliation resolution (min 10 chars):');
    if (!proposed) return;
    setErrorMsg('');
    try {
      await proposeDiscrepancyResolution(id, { proposed_resolution: proposed });
      setSuccessMsg('Discrepancy resolution proposed.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to propose resolution.');
    }
  };

  const handleDecideDiscrepancy = async (id, decision) => {
    const note = window.prompt(`${decision} discrepancy note:`);
    if (!note) return;
    const pwd = window.prompt('Confirm password for discrepancy decision:');
    if (!pwd) return;
    setErrorMsg('');
    try {
      await decideDiscrepancyResolution(id, { decision, decision_note: note, actorPassword: pwd });
      setSuccessMsg(`Discrepancy ${decision.toLowerCase()}.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to decide discrepancy.');
    }
  };

  return (
    <div className="cc-stack" style={{ gap: 16 }}>
      <div className="cc-page-header">
        <div>
          <h1 className="cc-page-title">Company Income & Reconciliation</h1>
          <p className="cc-muted">Read-only subscription revenue sync, manual operating revenue, capital inflows (separated from revenue), refund adjustments, and reconciliation.</p>
        </div>
        <div className="cc-row" style={{ gap: 8 }}>
          <input type="month" className="cc-input" style={{ width: 150 }} value={periodKey} onChange={(e) => setPeriodKey(e.target.value)} />
          <select className="cc-select" style={{ width: 180 }} value={incomeClass} onChange={(e) => setIncomeClass(e.target.value)}>
            <option value="">All Income Classes</option>
            <option value="OPERATING_REVENUE">OPERATING_REVENUE</option>
            <option value="CAPITAL_INFLOW">CAPITAL_INFLOW</option>
          </select>
          {canManageIncome && (
            <button type="button" className="cc-btn cc-btn-primary cc-btn-sm" onClick={handleSyncSubscriptions}>
              Sync Verified Subscriptions
            </button>
          )}
        </div>
      </div>

      {errorMsg && <div className="cc-alert cc-alert-danger">{errorMsg}</div>}
      {successMsg && <div className="cc-alert cc-alert-success">{successMsg}</div>}

      {canManageIncome && (
        <div className="cc-grid-2">
          <form className="cc-panel cc-stack" style={{ gap: 10 }} onSubmit={handleManualIncome}>
            <h2 className="cc-section-title">Record Operating Income or Capital Inflow</h2>
            <div className="cc-grid-2">
              <select className="cc-select" value={manualForm.source_type} onChange={(e) => setManualForm({ ...manualForm, source_type: e.target.value })}>
                <option value="OTHER_OPERATING">OTHER_OPERATING (Revenue)</option>
                <option value="CAPITAL_CONTRIBUTION">CAPITAL_CONTRIBUTION (Non-Revenue Inflow)</option>
              </select>
              <input type="month" className="cc-input" value={manualForm.period_key} onChange={(e) => setManualForm({ ...manualForm, period_key: e.target.value })} required />
            </div>
            <div className="cc-grid-3">
              <input type="number" step="0.01" className="cc-input" placeholder="Gross INR" value={manualForm.gross_amount_inr} onChange={(e) => setManualForm({ ...manualForm, gross_amount_inr: e.target.value })} required />
              <input type="number" step="0.01" className="cc-input" placeholder="Gateway Fee INR" value={manualForm.gateway_fee_inr} onChange={(e) => setManualForm({ ...manualForm, gateway_fee_inr: e.target.value })} />
              <input className="cc-input" placeholder="Payment Ref (optional)" value={manualForm.source_payment_ref} onChange={(e) => setManualForm({ ...manualForm, source_payment_ref: e.target.value })} />
            </div>
            <input className="cc-input" placeholder="Operational notes (min 5 chars)" value={manualForm.notes} onChange={(e) => setManualForm({ ...manualForm, notes: e.target.value })} required />
            <button type="submit" className="cc-btn cc-btn-primary cc-btn-sm">Record Income</button>
          </form>

          <form className="cc-panel cc-stack" style={{ gap: 10 }} onSubmit={handleRefundAdjustment}>
            <h2 className="cc-section-title">Record Linked Income Refund / Reversal</h2>
            <div className="cc-grid-2">
              <input type="number" className="cc-input" placeholder="Income ID" value={refundForm.income_id} onChange={(e) => setRefundForm({ ...refundForm, income_id: e.target.value })} required />
              <select className="cc-select" value={refundForm.adjustment_type} onChange={(e) => setRefundForm({ ...refundForm, adjustment_type: e.target.value })}>
                <option value="PARTIAL_REFUND">PARTIAL_REFUND</option>
                <option value="FULL_REFUND">FULL_REFUND</option>
                <option value="REVERSAL">REVERSAL</option>
              </select>
            </div>
            <div className="cc-grid-2">
              <input type="number" step="0.01" className="cc-input" placeholder="Adjustment INR" value={refundForm.adjustment_amount_inr} onChange={(e) => setRefundForm({ ...refundForm, adjustment_amount_inr: e.target.value })} required />
              <input className="cc-input" placeholder="Provider Refund Ref" value={refundForm.provider_refund_ref} onChange={(e) => setRefundForm({ ...refundForm, provider_refund_ref: e.target.value })} required />
            </div>
            <input className="cc-input" placeholder="Reason (min 5 chars)" value={refundForm.reason} onChange={(e) => setRefundForm({ ...refundForm, reason: e.target.value })} required />
            <button type="submit" className="cc-btn cc-btn-secondary cc-btn-sm">Record Refund Adjustment</button>
          </form>
        </div>
      )}

      <div className="cc-panel">
        <h2 className="cc-section-title">Company Income Ledger</h2>
        <div className="cc-table-wrap">
          <table className="cc-table">
            <thead>
              <tr>
                <th>ID / Code</th>
                <th>Class</th>
                <th>Source</th>
                <th>Period (FY)</th>
                <th>Gross</th>
                <th>Net</th>
                <th>Refund Adj</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {incomeRows.length === 0 ? (
                <tr><td colSpan={8} className="cc-muted">No company income entries match the selected filters.</td></tr>
              ) : (
                incomeRows.map((row) => (
                  <tr key={row.income_id}>
                    <td>#{row.income_id} · {row.income_code}</td>
                    <td><span className={`cc-pill ${row.income_class === 'CAPITAL_INFLOW' ? 'cc-pill-info' : 'cc-pill-success'}`}>{row.income_class}</span></td>
                    <td>{row.source_type}</td>
                    <td>{row.period_key} ({row.fiscal_year})</td>
                    <td>{inr(row.gross_amount_inr)}</td>
                    <td>{inr(row.net_settlement_inr)}</td>
                    <td>{inr(row.adjusted_refund_inr)}</td>
                    <td>{row.payment_status} / {row.reconciliation_status}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="cc-grid-2">
        <div className="cc-panel">
          <h2 className="cc-section-title">Reconciliation Discrepancies</h2>
          <div className="cc-table-wrap">
            <table className="cc-table">
              <thead>
                <tr>
                  <th>ID / Type</th>
                  <th>Details</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {discrepancies.length === 0 ? (
                  <tr><td colSpan={4} className="cc-muted">No reconciliation discrepancies recorded.</td></tr>
                ) : (
                  discrepancies.map((d) => (
                    <tr key={d.discrepancy_id}>
                      <td>#{d.discrepancy_id} · {d.discrepancy_type}</td>
                      <td>{d.source_ref || '-'} — {d.details}</td>
                      <td>{d.status}</td>
                      <td className="cc-row" style={{ gap: 6 }}>
                        {canManageIncome && ['OPEN', 'REJECTED'].includes(d.status) && (
                          <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleProposeDiscrepancy(d.discrepancy_id)}>
                            Propose
                          </button>
                        )}
                        {canApprove && d.status === 'PROPOSED' && (
                          <>
                            <button type="button" className="cc-btn cc-btn-primary cc-btn-sm" onClick={() => handleDecideDiscrepancy(d.discrepancy_id, 'RESOLVED')}>
                              Resolve
                            </button>
                            <button type="button" className="cc-btn cc-btn-danger cc-btn-sm" onClick={() => handleDecideDiscrepancy(d.discrepancy_id, 'REJECTED')}>
                              Reject
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="cc-panel">
          <h2 className="cc-section-title">Recent Refund Adjustments & Sync Runs</h2>
          <div className="cc-stack" style={{ gap: 8 }}>
            {adjustments.slice(0, 8).map((a) => (
              <div key={a.adjustment_id} className="cc-muted" style={{ fontSize: '0.84rem' }}>
                Income #{a.income_id} · {a.adjustment_type} · {inr(a.adjustment_amount_inr)} · Ref: {a.provider_refund_ref}
              </div>
            ))}
            {runs.slice(0, 5).map((r) => (
              <div key={r.run_id} className="cc-muted" style={{ fontSize: '0.84rem' }}>
                Sync Run #{r.run_id} · Synced: {r.synced_count} · Skipped: {r.skipped_count} · Discrepancies: {r.discrepancy_count}
              </div>
            ))}
            {adjustments.length === 0 && runs.length === 0 && (
              <div className="cc-muted">No adjustments or sync runs yet.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
