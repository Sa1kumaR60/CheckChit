import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getAnalyticsOverview } from '../api/platformApi';
import PermissionGate from '../components/PermissionGate';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, getApiError } from '../utils/format';

export default function OverviewPage() {
  const { staff, hasPermission } = useAuth();
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadOverview = useCallback(async (selectedDays) => {
    setLoading(true);
    setError('');
    try {
      const res = await getAnalyticsOverview({ days: selectedDays });
      setData(res.data);
    } catch (err) {
      setError(getApiError(err, 'Unable to load platform overview metrics.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    getAnalyticsOverview({ days })
      .then((res) => {
        if (active) {
          setData(res.data);
          setError('');
        }
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load platform overview metrics.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [days]);

  const kycMax = Math.max(...(data?.users?.kyc_funnel || []).map((item) => item.users_count), 1);

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Command Center Overview</h1>
          <p className="cc-muted">
            Operational non-financial telemetry for {staff?.name} ({staff?.role_key})
          </p>
        </div>
        <div className="cc-row">
          <select
            className="cc-select"
            style={{ width: 150 }}
            aria-label="Analytics time window"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
          <button type="button" className="cc-btn cc-btn-secondary" onClick={() => loadOverview(days)} disabled={loading}>
            Refresh
          </button>
        </div>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}

      {loading && !data ? (
        <div className="cc-panel">Loading platform operational metrics...</div>
      ) : data ? (
        <>
          <div className="cc-grid cc-grid-4">
            <div className="cc-stat-card">
              <span className="cc-stat-label">Registered Accounts</span>
              <span className="cc-stat-value">{data.users.total_users}</span>
              <span className="cc-stat-sub">
                {data.users.members_count} members · {data.users.organizers_count} organizers ·{' '}
                {data.users.new_registrations_window} new ({days}d)
              </span>
            </div>

            <div className="cc-stat-card">
              <span className="cc-stat-label">Chit Groups</span>
              <span className="cc-stat-value">{data.groups.total_groups}</span>
              <span className="cc-stat-sub">
                {data.groups.active_groups} active · {data.groups.completed_groups} completed (non-financial)
              </span>
            </div>

            <div className="cc-stat-card">
              <span className="cc-stat-label">Support Queue</span>
              <span className="cc-stat-value">{data.support.open_tickets + data.support.in_progress_tickets}</span>
              <span className="cc-stat-sub">
                {data.support.open_tickets} open · {data.support.pending_high_priority} high priority ·{' '}
                {data.support.new_feedback} new feedback
              </span>
            </div>

            <div className="cc-stat-card">
              <span className="cc-stat-label">Comms & Staff Health</span>
              <span className="cc-stat-value">{data.communications.pending_approval_campaigns}</span>
              <span className="cc-stat-sub">
                pending campaign approvals · {data.staff.mfa_enabled_staff}/{data.staff.active_staff} active staff MFA
              </span>
            </div>
          </div>

          <div className="cc-panel">
            <h3 style={{ marginBottom: 12 }}>Quick Operational Modules</h3>
            <div className="cc-row">
              <PermissionGate permission="platform.users.read">
                <Link className="cc-btn cc-btn-secondary cc-btn-sm" to="/users">
                  Manage Users
                </Link>
              </PermissionGate>
              <PermissionGate permission="platform.organizers.read">
                <Link className="cc-btn cc-btn-secondary cc-btn-sm" to="/organizers">
                  Inspect Organizers
                </Link>
              </PermissionGate>
              <PermissionGate permission="platform.support.read">
                <Link className="cc-btn cc-btn-secondary cc-btn-sm" to="/support">
                  Open Support Queue
                </Link>
              </PermissionGate>
              <PermissionGate permission="platform.feedback.read">
                <Link className="cc-btn cc-btn-secondary cc-btn-sm" to="/feedback">
                  Review Feedback
                </Link>
              </PermissionGate>
              <PermissionGate
                anyOf={[
                  'platform.comms.send_individual',
                  'platform.campaigns.manage',
                  'platform.campaigns.approve',
                  'platform.campaigns.reconcile',
                ]}
              >
                <Link className="cc-btn cc-btn-secondary cc-btn-sm" to="/communications">
                  Communication Center
                </Link>
              </PermissionGate>
              <PermissionGate permission="platform.staff.read">
                <Link className="cc-btn cc-btn-secondary cc-btn-sm" to="/staff">
                  Staff & RBAC
                </Link>
              </PermissionGate>
              <PermissionGate permission="platform.audit.read">
                <Link className="cc-btn cc-btn-secondary cc-btn-sm" to="/audit-logs">
                  View Audit Logs
                </Link>
              </PermissionGate>
            </div>
          </div>

          <div className="cc-grid cc-grid-2">
            <div className="cc-panel">
              <h3 style={{ marginBottom: 14 }}>KYC Onboarding Funnel</h3>
              {data.users.kyc_funnel.length === 0 ? (
                <div className="cc-empty">No user KYC records recorded yet.</div>
              ) : (
                <div className="cc-form">
                  {data.users.kyc_funnel.map((row) => (
                    <div key={row.kyc_status} className="cc-bar-row">
                      <span>{row.kyc_status}</span>
                      <div className="cc-bar-track">
                        <div
                          className="cc-bar-fill"
                          style={{ width: `${Math.round((row.users_count / kycMax) * 100)}%` }}
                        />
                      </div>
                      <strong style={{ textAlign: 'right' }}>{row.users_count}</strong>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="cc-panel">
              <h3 style={{ marginBottom: 14 }}>Outreach & Campaigns Snapshot</h3>
              <div className="cc-form">
                <div className="cc-row" style={{ justifyContent: 'space-between' }}>
                  <span className="cc-muted">Total Campaigns Created</span>
                  <strong>{data.communications.total_campaigns}</strong>
                </div>
                <div className="cc-row" style={{ justifyContent: 'space-between' }}>
                  <span className="cc-muted">Scheduled Campaigns</span>
                  <strong>{data.communications.scheduled_campaigns}</strong>
                </div>
                <div className="cc-row" style={{ justifyContent: 'space-between' }}>
                  <span className="cc-muted">Completed Campaigns</span>
                  <strong>
                    {data.communications.completed_campaigns}
                    {data.communications.completed_with_issues_campaigns > 0
                      ? ` (${data.communications.completed_with_issues_campaigns} with issues)`
                      : ''}
                  </strong>
                </div>
                <div className="cc-row" style={{ justifyContent: 'space-between' }}>
                  <span className="cc-muted">Logged Phone Calls (Connected)</span>
                  <strong>
                    {data.communications.total_calls} ({data.communications.connected_calls})
                  </strong>
                </div>
                <div className="cc-row" style={{ justifyContent: 'space-between' }}>
                  <span className="cc-muted">Support Resolved (Avg Hrs)</span>
                  <strong>
                    {data.support.resolved_tickets} ({data.support.avg_resolution_hours ?? '—'}h)
                  </strong>
                </div>
              </div>
            </div>
          </div>

          <div className="cc-panel">
            <div className="cc-header-row" style={{ marginBottom: 12 }}>
              <h3>Recent Platform Security & Operations Activity</h3>
              {hasPermission('platform.audit.read') && (
                <Link className="cc-btn cc-btn-secondary cc-btn-sm" to="/audit-logs">
                  Full Audit Trail
                </Link>
              )}
            </div>
            {!hasPermission('platform.audit.read') ? (
              <div className="cc-alert cc-alert-info">
                Detailed audit activity is restricted to roles with the <code>platform.audit.read</code> permission.
              </div>
            ) : data.recent_activity.length === 0 ? (
              <div className="cc-empty">No recent platform audit events.</div>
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
                    </tr>
                  </thead>
                  <tbody>
                    {data.recent_activity.map((ev) => (
                      <tr key={ev.audit_id}>
                        <td>{formatDateTime(ev.created_at)}</td>
                        <td>
                          {ev.actor_name || 'System'}{' '}
                          <span className="cc-muted">({ev.actor_role_key || 'SYSTEM'})</span>
                        </td>
                        <td>
                          <code>{ev.action_type}</code>
                        </td>
                        <td>
                          {ev.target_type || '—'} {ev.target_id ? `#${ev.target_id}` : ''}
                        </td>
                        <td>
                          <StatusPill value={ev.outcome} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </>
  );
}
