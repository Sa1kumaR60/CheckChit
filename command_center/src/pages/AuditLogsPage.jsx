import { useCallback, useEffect, useState } from 'react';
import { listAuditLogs } from '../api/platformApi';
import StatusPill from '../components/StatusPill';
import { formatDateTime, getApiError } from '../utils/format';

export default function AuditLogsPage() {
  const [logs, setLogs] = useState([]);
  const [q, setQ] = useState('');
  const [actionType, setActionType] = useState('');
  const [targetType, setTargetType] = useState('');
  const [outcome, setOutcome] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedLog, setSelectedLog] = useState(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await listAuditLogs({
        q: q.trim() || undefined,
        action_type: actionType.trim() || undefined,
        target_type: targetType.trim() || undefined,
        outcome: outcome || undefined,
        from_date: fromDate || undefined,
        to_date: toDate || undefined,
        limit: 100,
      });
      setLogs(res.data.logs || []);
    } catch (err) {
      setError(getApiError(err, 'Unable to load platform audit logs.'));
    } finally {
      setLoading(false);
    }
  }, [q, actionType, targetType, outcome, fromDate, toDate]);

  useEffect(() => {
    let active = true;
    listAuditLogs({
      q: q.trim() || undefined,
      action_type: actionType.trim() || undefined,
      target_type: targetType.trim() || undefined,
      outcome: outcome || undefined,
      from_date: fromDate || undefined,
      to_date: toDate || undefined,
      limit: 100,
    })
      .then((res) => {
        if (active) {
          setLogs(res.data.logs || []);
          setError('');
        }
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load platform audit logs.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [q, actionType, targetType, outcome, fromDate, toDate]);

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Platform Audit & Security Logs</h1>
          <p className="cc-muted">
            Immutable redacted audit trail across staff auth, MFA, RBAC changes, contact reveals, support, and campaigns.
          </p>
        </div>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}

      <div className="cc-panel cc-form">
        <div className="cc-row">
          <input
            className="cc-input"
            style={{ flex: '1 1 200px' }}
            placeholder="Search action, reason, or staff name..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <input
            className="cc-input"
            style={{ width: 220 }}
            placeholder="Action type (exact, e.g. PLATFORM_MFA_...)"
            value={actionType}
            onChange={(e) => setActionType(e.target.value)}
          />
          <select className="cc-select" style={{ width: 140 }} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            <option value="">All Outcomes</option>
            <option value="SUCCESS">SUCCESS</option>
            <option value="DENIED">DENIED</option>
            <option value="FAILURE">FAILURE</option>
          </select>
          <input
            className="cc-input"
            style={{ width: 150 }}
            type="date"
            aria-label="From date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
          />
          <input
            className="cc-input"
            style={{ width: 150 }}
            type="date"
            aria-label="To date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
          />
          <button type="button" className="cc-btn cc-btn-secondary" onClick={loadLogs}>
            Filter
          </button>
        </div>
        <div className="cc-row">
          <span className="cc-muted">Quick presets:</span>
          <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => setOutcome('DENIED')}>
            Denied Actions
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-secondary cc-btn-sm"
            onClick={() => setActionType('PLATFORM_USER_CONTACT_REVEALED')}
          >
            Contact Reveals
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-secondary cc-btn-sm"
            onClick={() => setActionType('PLATFORM_CAMPAIGN_APPROVED')}
          >
            Campaign Approvals
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-secondary cc-btn-sm"
            onClick={() => {
              setQ('');
              setActionType('');
              setTargetType('');
              setOutcome('');
              setFromDate('');
              setToDate('');
            }}
          >
            Reset
          </button>
        </div>
      </div>

      <div className="cc-panel">
        <h3 style={{ marginBottom: 12 }}>Audit Events ({logs.length})</h3>
        {loading ? (
          <div className="cc-empty">Loading audit logs...</div>
        ) : logs.length === 0 ? (
          <div className="cc-empty">No audit events match your filters.</div>
        ) : (
          <div className="cc-table-wrap">
            <table className="cc-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Outcome</th>
                  <th>Reason</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((row) => (
                  <tr key={row.audit_id}>
                    <td>{formatDateTime(row.created_at)}</td>
                    <td>
                      <div>{row.actor_name || 'System'}</div>
                      <div className="cc-muted">
                        {row.actor_staff_code || '—'} · {row.actor_role_key || 'SYSTEM'}
                      </div>
                    </td>
                    <td>
                      <code>{row.action_type}</code>
                    </td>
                    <td>
                      {row.target_type || '—'} {row.target_id ? `#${row.target_id}` : ''}
                    </td>
                    <td>
                      <StatusPill value={row.outcome} />
                    </td>
                    <td>{row.reason || '—'}</td>
                    <td>
                      <button
                        type="button"
                        className="cc-btn cc-btn-secondary cc-btn-sm"
                        onClick={() => setSelectedLog(row)}
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedLog && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Audit Event Detail">
          <div className="cc-modal cc-form">
            <div className="cc-header-row">
              <h3>Audit Event #{selectedLog.audit_id}</h3>
              <StatusPill value={selectedLog.outcome} />
            </div>
            <div className="cc-code-box">
              <div>
                <strong>Event UUID:</strong> {selectedLog.event_uuid}
              </div>
              <div>
                <strong>Action:</strong> {selectedLog.action_type}
              </div>
              <div>
                <strong>Actor:</strong> {selectedLog.actor_name || 'System'} ({selectedLog.actor_role_key})
              </div>
              <div>
                <strong>IP Address:</strong> {selectedLog.ip_address || '—'}
              </div>
              <div>
                <strong>Timestamp:</strong> {formatDateTime(selectedLog.created_at)}
              </div>
              {selectedLog.reason && (
                <div>
                  <strong>Reason:</strong> {selectedLog.reason}
                </div>
              )}
              <pre style={{ marginTop: 10, whiteSpace: 'pre-wrap' }}>
                {JSON.stringify(selectedLog.metadata_json || {}, null, 2)}
              </pre>
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn" onClick={() => setSelectedLog(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
