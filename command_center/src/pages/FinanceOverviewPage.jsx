import { useCallback, useEffect, useState } from 'react';
import { exportFinanceReport, getFinanceOverview } from '../api/platformApi';
import { useAuth } from '../context/AuthContext';

const inr = (v) => `₹${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function FinanceOverviewPage() {
  const { hasPermission } = useAuth();
  const canExport = hasPermission('platform.finance.export') || hasPermission('platform.finance.manage');
  const [periodKey, setPeriodKey] = useState(new Date().toISOString().slice(0, 7));
  const [data, setData] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  const loadData = useCallback(async () => {
    setErrorMsg('');
    try {
      const res = await getFinanceOverview({ period_key: periodKey });
      setData(res.data);
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Failed to load finance overview.');
    }
  }, [periodKey]);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadData();
    });
    return () => {
      active = false;
    };
  }, [loadData]);

  const handleExport = async (fmt) => {
    try {
      const res = await exportFinanceReport({ report_type: 'EXPENSE_SUMMARY', export_format: fmt, period_key: periodKey });
      const url = window.URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `checkchit_finance_${periodKey}.${fmt.toLowerCase()}`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg(err?.response?.data?.message || 'Export failed.');
    }
  };

  return (
    <div className="cc-stack" style={{ gap: 16 }}>
      <div className="cc-page-header">
        <div>
          <h1 className="cc-page-title">Company Finance Overview</h1>
          <p className="cc-muted">Internal company budgets, approved commitments, cash payments, and operating revenue (isolated from customer chit funds).</p>
        </div>
        <div className="cc-row" style={{ gap: 8 }}>
          <input type="month" className="cc-input" style={{ width: 160 }} value={periodKey} onChange={(e) => setPeriodKey(e.target.value)} />
          {canExport && (
            <>
              <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleExport('PDF')}>Export PDF</button>
              <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleExport('XLSX')}>Export Excel</button>
            </>
          )}
        </div>
      </div>

      {errorMsg && <div className="cc-alert cc-alert-danger">{errorMsg}</div>}

      {data && (
        <div className="cc-grid-4" style={{ gap: 12 }}>
          <div className="cc-panel" style={{ padding: 14 }}>
            <div className="cc-muted">Available Company-Wide Budget</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>{inr(data.budgets?.available_company_wide_budget_inr)}</div>
          </div>
          <div className="cc-panel" style={{ padding: 14 }}>
            <div className="cc-muted">Available Department Budgets</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>{inr(data.budgets?.available_department_budget_inr)}</div>
          </div>
          <div className="cc-panel" style={{ padding: 14 }}>
            <div className="cc-muted">Outstanding Commitments (Approved)</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>{inr(data.budgets?.outstanding_commitments_inr)}</div>
          </div>
          <div className="cc-panel" style={{ padding: 14 }}>
            <div className="cc-muted">Actual Cash Expenses Paid</div>
            <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>{inr(data.expenses?.total_actual_paid_inr)}</div>
          </div>

          {data.income && (
            <>
              <div className="cc-panel" style={{ padding: 14 }}>
                <div className="cc-muted">Confirmed Operating Revenue</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>{inr(data.income.confirmed_operating_revenue_inr)}</div>
              </div>
              <div className="cc-panel" style={{ padding: 14 }}>
                <div className="cc-muted">Capital Inflows (Separate)</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 700 }}>{inr(data.income.capital_inflows_inr)}</div>
              </div>
              <div className="cc-panel" style={{ padding: 14 }}>
                <div className="cc-muted">Vendor Refunds / Bank Reversals</div>
                <div style={{ fontSize: '1rem', fontWeight: 600 }}>
                  {inr(data.reversals?.approved_vendor_refunds_inr)} / {inr(data.reversals?.approved_bank_reversals_inr)}
                </div>
              </div>
              <div className="cc-panel" style={{ padding: 14 }}>
                <div className="cc-muted">Pending Approvals / Payments / Disc.</div>
                <div style={{ fontSize: '1rem', fontWeight: 600 }}>
                  {data.expenses?.pending_approvals_count || 0} / {data.expenses?.pending_payments_count || 0} / {data.openDiscrepanciesCount || 0}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
