import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getOrganizerDetail, listOrganizers } from '../api/platformApi';
import StatusPill from '../components/StatusPill';
import { formatDate, getApiError } from '../utils/format';

export default function OrganizersPage() {
  const [q, setQ] = useState('');
  const [accountStatus, setAccountStatus] = useState('');
  const [verificationStatus, setVerificationStatus] = useState('');
  const [organizers, setOrganizers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadOrganizers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await listOrganizers({
        q: q.trim() || undefined,
        account_status: accountStatus || undefined,
        verification_status: verificationStatus || undefined,
      });
      setOrganizers(res.data.organizers || []);
    } catch (err) {
      setError(getApiError(err, 'Unable to load organizers directory.'));
    } finally {
      setLoading(false);
    }
  }, [q, accountStatus, verificationStatus]);

  useEffect(() => {
    let active = true;
    listOrganizers({
      q: q.trim() || undefined,
      account_status: accountStatus || undefined,
      verification_status: verificationStatus || undefined,
    })
      .then((res) => {
        if (active) {
          setOrganizers(res.data.organizers || []);
          setError('');
        }
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load organizers directory.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [q, accountStatus, verificationStatus]);

  const openDetail = async (userId) => {
    setSelectedId(userId);
    setDetailLoading(true);
    setError('');
    try {
      const res = await getOrganizerDetail(userId);
      setDetail(res.data);
    } catch (err) {
      setError(getApiError(err, 'Unable to load organizer profile.'));
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Organizers Directory</h1>
          <p className="cc-muted">Non-financial overview of chit fund organizers, onboarding state, and group counts.</p>
        </div>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}

      <div className="cc-panel">
        <div className="cc-row">
          <input
            className="cc-input"
            style={{ flex: '1 1 240px' }}
            placeholder="Search organizer by name or ID..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select
            className="cc-select"
            style={{ width: 170 }}
            value={accountStatus}
            onChange={(e) => setAccountStatus(e.target.value)}
          >
            <option value="">All Statuses</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="SUSPENDED">SUSPENDED</option>
            <option value="DEACTIVATED">DEACTIVATED</option>
          </select>
          <select
            className="cc-select"
            style={{ width: 180 }}
            value={verificationStatus}
            onChange={(e) => setVerificationStatus(e.target.value)}
          >
            <option value="">All Verification</option>
            <option value="VERIFIED">VERIFIED</option>
            <option value="PENDING">PENDING</option>
            <option value="REJECTED">REJECTED</option>
          </select>
          <button type="button" className="cc-btn cc-btn-secondary" onClick={loadOrganizers} disabled={loading}>
            Filter
          </button>
        </div>
      </div>

      <div className="cc-grid cc-grid-2">
        <div className="cc-panel">
          <h3 style={{ marginBottom: 12 }}>Organizers ({organizers.length})</h3>
          {loading ? (
            <div className="cc-empty">Loading organizers...</div>
          ) : organizers.length === 0 ? (
            <div className="cc-empty">No organizers match current filters.</div>
          ) : (
            <div className="cc-table-wrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Organizer</th>
                    <th>Status / KYC</th>
                    <th>Groups</th>
                    <th>Contact</th>
                  </tr>
                </thead>
                <tbody>
                  {organizers.map((org) => (
                    <tr
                      key={org.user_id}
                      style={{
                        cursor: 'pointer',
                        background: selectedId === org.user_id ? 'rgba(99, 102, 241, 0.14)' : undefined,
                      }}
                      onClick={() => openDetail(org.user_id)}
                    >
                      <td>
                        <strong>{org.name}</strong>
                        <div className="cc-muted">ID #{org.user_id}</div>
                      </td>
                      <td>
                        <StatusPill value={org.account_status} />{' '}
                        <StatusPill value={org.verification_status} />{' '}
                        <span className="cc-muted">KYC: {org.kyc_summary?.status || 'NOT_STARTED'}</span>
                      </td>
                      <td>
                        {org.active_groups_count} active / {org.managed_groups_count} total
                      </td>
                      <td>
                        <div>{org.email || 'Restricted'}</div>
                        <div className="cc-muted">{org.phone || 'Restricted'}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="cc-panel">
          {!selectedId ? (
            <div className="cc-empty">Select an organizer to inspect managed non-financial chit groups.</div>
          ) : detailLoading ? (
            <div className="cc-empty">Loading organizer profile...</div>
          ) : detail?.organizer ? (
            <div className="cc-form">
              <div className="cc-header-row">
                <div>
                  <h3>{detail.organizer.name}</h3>
                  <div className="cc-row" style={{ marginTop: 6 }}>
                    <StatusPill value={detail.organizer.account_status} />
                    <StatusPill value={detail.organizer.verification_status} />
                    {detail.organizer.kyc_summary?.status && (
                      <StatusPill value={detail.organizer.kyc_summary.status} />
                    )}
                  </div>
                </div>
                <span className="cc-muted">Organizer #{detail.organizer.user_id}</span>
              </div>

              <h4>Managed Chit Groups ({detail.managed_groups?.length || 0})</h4>
              {detail.managed_groups?.length === 0 ? (
                <div className="cc-empty">No chit groups created by this organizer.</div>
              ) : (
                <div className="cc-table-wrap">
                  <table className="cc-table">
                    <thead>
                      <tr>
                        <th>Group</th>
                        <th>Format</th>
                        <th>Status</th>
                        <th>Capacity</th>
                        <th>Timeline</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.managed_groups.map((grp) => (
                        <tr key={grp.chit_id}>
                          <td>
                            <Link to={`/chits?chitId=${grp.chit_id}`} style={{ textDecoration: 'underline' }}>
                              {grp.group_name}
                            </Link>
                          </td>
                          <td>
                            {grp.type} ({grp.chit_format})
                          </td>
                          <td>
                            <StatusPill value={grp.group_status} />
                          </td>
                          <td>
                            {grp.joined_members_count}/{grp.total_members}
                          </td>
                          <td>
                            {formatDate(grp.start_date)} · {grp.duration_months}m
                          </td>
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
    </>
  );
}
