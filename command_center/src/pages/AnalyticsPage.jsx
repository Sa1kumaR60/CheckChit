import { useCallback, useEffect, useState } from 'react';
import { getAnalyticsOverview } from '../api/platformApi';
import StatusPill from '../components/StatusPill';
import { formatDateTime, getApiError } from '../utils/format';

export default function AnalyticsPage() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadAnalytics = useCallback(async (selectedDays) => {
    setLoading(true);
    setError('');
    try {
      const res = await getAnalyticsOverview({ days: selectedDays });
      setData(res.data);
    } catch (err) {
      setError(getApiError(err, 'Unable to load platform analytics report.'));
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
        if (active) setError(getApiError(err, 'Unable to load platform analytics report.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [days]);

  const maxTrend = Math.max(...(data?.users?.registration_trend || []).map((d) => d.total_signups), 1);

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Reports & Platform Analytics</h1>
          <p className="cc-muted">
            Growth, verification, support SLA, outreach delivery, and staff compliance metrics (zero financial telemetry).
          </p>
        </div>
        <div className="cc-row">
          <select
            className="cc-select"
            style={{ width: 150 }}
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
          <button type="button" className="cc-btn cc-btn-secondary" onClick={() => loadAnalytics(days)} disabled={loading}>
            Refresh
          </button>
        </div>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}

      {loading && !data ? (
        <div className="cc-panel">Generating non-financial platform analytics...</div>
      ) : data ? (
        <>
          <div className="cc-grid cc-grid-4">
            <div className="cc-stat-card">
              <span className="cc-stat-label">Active vs Inactive Users</span>
              <span className="cc-stat-value">{data.users.active_users}</span>
              <span className="cc-stat-sub">
                {data.users.inactive_users} suspended/deactivated · {data.users.new_registrations_7d} signups (7d)
              </span>
            </div>
            <div className="cc-stat-card">
              <span className="cc-stat-label">Contact Verification</span>
              <span className="cc-stat-value">{data.users.phone_verified_count}</span>
              <span className="cc-stat-sub">
                phone verified · {data.users.email_verified_count} email verified (out of {data.users.total_users})
              </span>
            </div>
            <div className="cc-stat-card">
              <span className="cc-stat-label">Feedback Sentiment</span>
              <span className="cc-stat-value">{data.support.total_feedback}</span>
              <span className="cc-stat-sub">
                {data.support.positive_feedback} positive · {data.support.negative_feedback} negative ·{' '}
                {data.support.resolved_feedback} actioned
              </span>
            </div>
            <div className="cc-stat-card">
              <span className="cc-stat-label">Ticket Resolution SLA</span>
              <span className="cc-stat-value">
                {data.support.avg_resolution_hours !== null ? `${data.support.avg_resolution_hours}h` : '—'}
              </span>
              <span className="cc-stat-sub">
                {data.support.resolved_tickets} resolved / {data.support.total_tickets} total tickets
              </span>
            </div>
          </div>

          <div className="cc-grid cc-grid-2">
            <div className="cc-panel">
              <h3 style={{ marginBottom: 14 }}>Daily User Registration Trend ({days}d)</h3>
              {data.users.registration_trend.length === 0 ? (
                <div className="cc-empty">No signups recorded in this time window.</div>
              ) : (
                <div className="cc-form">
                  {data.users.registration_trend.map((row) => (
                    <div key={row.date} className="cc-bar-row">
                      <span>{row.date}</span>
                      <div className="cc-bar-track">
                        <div
                          className="cc-bar-fill"
                          style={{ width: `${Math.round((row.total_signups / maxTrend) * 100)}%` }}
                        />
                      </div>
                      <span style={{ textAlign: 'right' }}>
                        <strong>{row.total_signups}</strong>{' '}
                        <span className="cc-muted">({row.member_signups}M/{row.organizer_signups}O)</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="cc-panel">
              <h3 style={{ marginBottom: 14 }}>Outreach Delivery Breakdown</h3>
              {data.communications.outreach_by_channel.length === 0 ? (
                <div className="cc-empty">No outreach logs recorded yet.</div>
              ) : (
                <div className="cc-table-wrap">
                  <table className="cc-table">
                    <thead>
                      <tr>
                        <th>Channel</th>
                        <th>Delivery Status</th>
                        <th>Count</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.communications.outreach_by_channel.map((item) => (
                        <tr key={`${item.channel}-${item.status}`}>
                          <td>{item.channel}</td>
                          <td>
                            <StatusPill value={item.status} />
                          </td>
                          <td>
                            <strong>{item.total_count}</strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="cc-panel">
            <h3 style={{ marginBottom: 12 }}>Staff Operational Activity ({days}d Window)</h3>
            {data.staff.top_activity.length === 0 ? (
              <div className="cc-empty">No staff actions recorded in this window.</div>
            ) : (
              <div className="cc-table-wrap">
                <table className="cc-table">
                  <thead>
                    <tr>
                      <th>Staff Member</th>
                      <th>Code</th>
                      <th>Role</th>
                      <th>Actions</th>
                      <th>Last Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.staff.top_activity.map((member) => (
                      <tr key={member.staff_id}>
                        <td>{member.staff_name}</td>
                        <td>
                          <code>{member.staff_code}</code>
                        </td>
                        <td>{member.role_key}</td>
                        <td>
                          <strong>{member.actions_count}</strong>
                        </td>
                        <td>{formatDateTime(member.last_action_at)}</td>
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
