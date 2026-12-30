import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  exportUsersCsv,
  exportUsersJson,
  getUserSummary,
  listUsers,
  revealUserContact,
  updateUserStatus,
} from '../api/platformApi';
import PermissionGate from '../components/PermissionGate';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { downloadTextFile, formatDate, formatDateTime, getApiError } from '../utils/format';

export default function UsersPage() {
  const { hasPermission, hasAnyPermission } = useAuth();
  const navigate = useNavigate();

  const [q, setQ] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [selectedUserId, setSelectedUserId] = useState(null);
  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(false);

  const [revealOpen, setRevealOpen] = useState(false);
  const [revealReason, setRevealReason] = useState('');
  const [revealedContact, setRevealedContact] = useState(null);
  const [revealBusy, setRevealBusy] = useState(false);

  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [nextStatus, setNextStatus] = useState('SUSPENDED');
  const [statusReason, setStatusReason] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);

  const canRevealContact =
    hasPermission('platform.users.contact.reveal') &&
    hasAnyPermission('platform.users.contact.email.read', 'platform.users.contact.phone.read');

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await listUsers({
        q: q.trim() || undefined,
        role: roleFilter || undefined,
        account_status: statusFilter || undefined,
        limit: 50,
      });
      setUsers(res.data.users || []);
    } catch (err) {
      setError(getApiError(err, 'Unable to load user directory.'));
    } finally {
      setLoading(false);
    }
  }, [q, roleFilter, statusFilter]);

  useEffect(() => {
    let active = true;
    listUsers({
      q: q.trim() || undefined,
      role: roleFilter || undefined,
      account_status: statusFilter || undefined,
      limit: 50,
    })
      .then((res) => {
        if (active) {
          setUsers(res.data.users || []);
          setError('');
        }
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load user directory.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [q, roleFilter, statusFilter]);

  const openSummary = async (userId) => {
    setSelectedUserId(userId);
    setSummaryLoading(true);
    setRevealedContact(null);
    setError('');
    try {
      const res = await getUserSummary(userId);
      setSummary(res.data);
    } catch (err) {
      setError(getApiError(err, 'Unable to load user summary.'));
    } finally {
      setSummaryLoading(false);
    }
  };

  const handleExport = async (format) => {
    setError('');
    setBanner('');
    try {
      const params = {
        q: q.trim() || undefined,
        role: roleFilter || undefined,
        account_status: statusFilter || undefined,
        limit: 100,
      };
      if (format === 'csv') {
        const res = await exportUsersCsv(params);
        downloadTextFile('users-non-financial.csv', res.data, 'text/csv;charset=utf-8');
      } else {
        const res = await exportUsersJson(params);
        downloadTextFile('users-non-financial.json', JSON.stringify(res.data, null, 2), 'application/json');
      }
      setBanner(`Non-financial ${format.toUpperCase()} export generated and audited.`);
    } catch (err) {
      setError(getApiError(err, 'Unable to export users directory.'));
    }
  };

  const handleRevealSubmit = async (e) => {
    e.preventDefault();
    if (!selectedUserId) return;
    setRevealBusy(true);
    setError('');
    try {
      const res = await revealUserContact(selectedUserId, { reason: revealReason.trim() });
      setRevealedContact(res.data);
      setRevealOpen(false);
      setRevealReason('');
      setBanner(`Audited contact reveal recorded for user #${selectedUserId}.`);
    } catch (err) {
      setError(getApiError(err, 'Unable to reveal user contact.'));
    } finally {
      setRevealBusy(false);
    }
  };

  const handleStatusSubmit = async (e) => {
    e.preventDefault();
    if (!selectedUserId) return;
    setStatusBusy(true);
    setError('');
    try {
      await updateUserStatus(selectedUserId, { account_status: nextStatus, reason: statusReason.trim() });
      setStatusModalOpen(false);
      setStatusReason('');
      setBanner(`User #${selectedUserId} status updated to ${nextStatus}.`);
      await Promise.all([loadDirectory(), openSummary(selectedUserId)]);
    } catch (err) {
      setError(getApiError(err, 'Unable to update account status.'));
    } finally {
      setStatusBusy(false);
    }
  };

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>User Directory</h1>
          <p className="cc-muted">
            Privacy-guarded member & organizer profiles, KYC onboarding status, and non-financial chit participation.
          </p>
        </div>
        <div className="cc-row">
          <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleExport('csv')}>
            Export CSV
          </button>
          <button type="button" className="cc-btn cc-btn-secondary cc-btn-sm" onClick={() => handleExport('json')}>
            Export JSON
          </button>
        </div>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {banner && <div className="cc-alert cc-alert-success">{banner}</div>}

      <div className="cc-panel">
        <div className="cc-row">
          <input
            className="cc-input"
            style={{ flex: '1 1 240px' }}
            placeholder="Search by user ID or name..."
            aria-label="Search users"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select
            className="cc-select"
            style={{ width: 170 }}
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
          >
            <option value="">All Roles</option>
            <option value="MEMBER">Member</option>
            <option value="ADMIN">Organizer</option>
          </select>
          <select
            className="cc-select"
            style={{ width: 180 }}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">All Account Statuses</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="SUSPENDED">SUSPENDED</option>
            <option value="DEACTIVATED">DEACTIVATED</option>
          </select>
          <button type="button" className="cc-btn cc-btn-secondary" onClick={loadDirectory} disabled={loading}>
            Search
          </button>
        </div>
      </div>

      <div className="cc-grid cc-grid-2">
        <div className="cc-panel">
          <h3 style={{ marginBottom: 12 }}>Directory Results ({users.length})</h3>
          {loading ? (
            <div className="cc-empty">Loading users...</div>
          ) : users.length === 0 ? (
            <div className="cc-empty">No matching users found.</div>
          ) : (
            <div className="cc-table-wrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Role</th>
                    <th>Verification / KYC</th>
                    <th>Status</th>
                    <th>Contact</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr
                      key={u.user_id}
                      style={{
                        cursor: 'pointer',
                        background: selectedUserId === u.user_id ? 'rgba(99, 102, 241, 0.14)' : undefined,
                      }}
                      onClick={() => openSummary(u.user_id)}
                    >
                      <td>
                        <strong>{u.name}</strong>
                        <div className="cc-muted">ID #{u.user_id}</div>
                      </td>
                      <td>{u.role === 'ADMIN' ? 'Organizer' : u.role}</td>
                      <td>
                        <StatusPill value={u.verification_status} />{' '}
                        <span className="cc-muted">KYC: {u.kyc_summary?.status || 'NOT_STARTED'}</span>
                      </td>
                      <td>
                        <StatusPill value={u.account_status} />
                      </td>
                      <td>
                        <div>{u.email || 'Restricted'}</div>
                        <div className="cc-muted">{u.phone || 'Restricted'}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="cc-panel">
          {!selectedUserId ? (
            <div className="cc-empty">Select a user from the directory to view non-financial operational details.</div>
          ) : summaryLoading ? (
            <div className="cc-empty">Loading non-financial summary...</div>
          ) : summary?.user ? (
            <div className="cc-form">
              <div className="cc-header-row">
                <div>
                  <h3>
                    {summary.user.name} <span className="cc-muted">(#{summary.user.user_id})</span>
                  </h3>
                  <div className="cc-row" style={{ marginTop: 6 }}>
                    <StatusPill value={summary.user.account_status} />
                    <StatusPill value={summary.user.verification_status} />
                    {summary.user.kyc_summary?.status && (
                      <>
                        <span className="cc-muted">KYC:</span>
                        <StatusPill value={summary.user.kyc_summary.status} />
                      </>
                    )}
                    {summary.user.kyc_summary?.aadhaar_verified && <span className="cc-pill cc-pill-info">Aadhaar</span>}
                    {summary.user.kyc_summary?.pan_verified && <span className="cc-pill cc-pill-info">PAN</span>}
                  </div>
                </div>
                <div className="cc-row">
                  {canRevealContact && (
                    <button
                      type="button"
                      className="cc-btn cc-btn-secondary cc-btn-sm"
                      onClick={() => setRevealOpen(true)}
                    >
                      Reveal Contact
                    </button>
                  )}
                  <PermissionGate permission="platform.users.status.write">
                    <button
                      type="button"
                      className="cc-btn cc-btn-danger cc-btn-sm"
                      onClick={() => {
                        setNextStatus(summary.user.account_status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE');
                        setStatusModalOpen(true);
                      }}
                    >
                      Update Status
                    </button>
                  </PermissionGate>
                </div>
              </div>

              <div className="cc-code-box">
                <div>
                  <strong>Email:</strong> {revealedContact?.email ?? summary.user.email ?? 'Hidden for your role'}
                </div>
                <div>
                  <strong>Phone:</strong> {revealedContact?.phone ?? summary.user.phone ?? 'Hidden for your role'}
                </div>
                <div>
                  <strong>Language:</strong> {summary.user.preferred_language || 'en'} · <strong>Created:</strong>{' '}
                  {formatDateTime(summary.user.created_at)}
                </div>
                <div>
                  <strong>Contact Visibility:</strong>{' '}
                  {revealedContact
                    ? `AUDITED_REVEAL (${(revealedContact.revealed_channels || []).join(', ')})`
                    : `Email ${summary.user.contact_visibility?.email || 'HIDDEN'} · Phone ${summary.user.contact_visibility?.phone || 'HIDDEN'}`}
                </div>
              </div>

              <div className="cc-row">
                <PermissionGate permission="platform.comms.send_individual">
                  <button
                    type="button"
                    className="cc-btn cc-btn-secondary cc-btn-sm"
                    onClick={() => navigate(`/communications?tab=outreach&userId=${summary.user.user_id}`)}
                  >
                    Send Outreach
                  </button>
                </PermissionGate>
                <PermissionGate permission="platform.comms.call_log">
                  <button
                    type="button"
                    className="cc-btn cc-btn-secondary cc-btn-sm"
                    onClick={() => navigate(`/communications?tab=calls&userId=${summary.user.user_id}`)}
                  >
                    Log Phone Call
                  </button>
                </PermissionGate>
              </div>

              <h4>Non-Financial Chit Participation ({summary.memberships?.length || 0})</h4>
              {summary.memberships?.length === 0 ? (
                <div className="cc-empty">No chit group participations on record.</div>
              ) : (
                <div className="cc-table-wrap">
                  <table className="cc-table">
                    <thead>
                      <tr>
                        <th>Group</th>
                        <th>Type</th>
                        <th>Group Status</th>
                        <th>Participation</th>
                        <th>Joined</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.memberships.map((m) => (
                        <tr key={`${m.chit_id}-${m.assigned_month}`}>
                          <td>{m.group_name}</td>
                          <td>
                            {m.type} ({m.chit_format})
                          </td>
                          <td>
                            <StatusPill value={m.group_status} />
                          </td>
                          <td>
                            <StatusPill value={m.participation_status} />
                          </td>
                          <td>{formatDate(m.joined_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {revealOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Audited Contact Reveal">
          <form className="cc-modal cc-form" onSubmit={handleRevealSubmit}>
            <h3>Audited Full Contact Reveal</h3>
            <p className="cc-muted">
              Every full contact reveal is permanently logged to platform audit logs with your reason.
            </p>
            <div className="cc-field">
              <label htmlFor="cc-reveal-reason">Operational Reason (5-250 chars)</label>
              <textarea
                id="cc-reveal-reason"
                className="cc-textarea"
                value={revealReason}
                onChange={(e) => setRevealReason(e.target.value)}
                minLength={5}
                maxLength={250}
                placeholder="e.g., Verifying user callback request for support ticket"
                required
              />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setRevealOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="cc-btn" disabled={revealBusy}>
                {revealBusy ? 'Recording Audit...' : 'Reveal Contact'}
              </button>
            </div>
          </form>
        </div>
      )}

      {statusModalOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Update User Account Status">
          <form className="cc-modal cc-form" onSubmit={handleStatusSubmit}>
            <h3>Update Consumer Account Status</h3>
            <div className="cc-alert cc-alert-warning">
              Suspending or deactivating an account immediately revokes active consumer sessions without altering financial ledgers.
            </div>
            <div className="cc-field">
              <label htmlFor="cc-next-user-status">Target Status</label>
              <select
                id="cc-next-user-status"
                className="cc-select"
                value={nextStatus}
                onChange={(e) => setNextStatus(e.target.value)}
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="SUSPENDED">SUSPENDED</option>
                <option value="DEACTIVATED">DEACTIVATED</option>
              </select>
            </div>
            <div className="cc-field">
              <label htmlFor="cc-status-reason">Operational Reason (5-250 chars)</label>
              <textarea
                id="cc-status-reason"
                className="cc-textarea"
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                minLength={5}
                maxLength={250}
                required
              />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setStatusModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="cc-btn cc-btn-danger" disabled={statusBusy}>
                {statusBusy ? 'Saving...' : 'Confirm Status Change'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
