import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getChitDetail, listChits } from '../api/platformApi';
import StatusPill from '../components/StatusPill';
import { formatDate, getApiError } from '../utils/format';

export default function ChitsPage() {
  const [searchParams] = useSearchParams();
  const initialChitId = searchParams.get('chitId');

  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [chitFormat, setChitFormat] = useState('');
  const [chits, setChits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [selectedId, setSelectedId] = useState(initialChitId ? Number(initialChitId) : null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadChits = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await listChits({
        q: q.trim() || undefined,
        status: status || undefined,
        type: type || undefined,
        chit_format: chitFormat || undefined,
      });
      setChits(res.data.chits || []);
    } catch (err) {
      setError(getApiError(err, 'Unable to load chit participation groups.'));
    } finally {
      setLoading(false);
    }
  }, [q, status, type, chitFormat]);

  const openDetail = useCallback(async (chitId) => {
    setSelectedId(chitId);
    setDetailLoading(true);
    setError('');
    try {
      const res = await getChitDetail(chitId);
      setDetail(res.data);
    } catch (err) {
      setError(getApiError(err, 'Unable to load chit group participation.'));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    listChits({
      q: q.trim() || undefined,
      status: status || undefined,
      type: type || undefined,
      chit_format: chitFormat || undefined,
    })
      .then((res) => {
        if (active) {
          setChits(res.data.chits || []);
          setError('');
        }
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load chit participation groups.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [q, status, type, chitFormat]);

  useEffect(() => {
    if (!initialChitId) return undefined;
    let active = true;
    getChitDetail(Number(initialChitId))
      .then((res) => {
        if (active) setDetail(res.data);
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load chit group participation.'));
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialChitId]);

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Chit Group Participation</h1>
          <p className="cc-muted">
            Non-financial operational roster only: group structure and normalized participant status without amounts, dues, or auctions.
          </p>
        </div>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}

      <div className="cc-panel">
        <div className="cc-row">
          <input
            className="cc-input"
            style={{ flex: '1 1 220px' }}
            placeholder="Search group name, organizer name, or ID..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select className="cc-select" style={{ width: 190 }} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="DRAFT">DRAFT</option>
            <option value="WAITING_CONFIG">WAITING_CONFIG</option>
            <option value="WAITING_MEMBERS">WAITING_MEMBERS</option>
            <option value="READY_TO_START">READY_TO_START</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="PAYMENT_COLLECTION">PAYMENT_COLLECTION</option>
            <option value="AUCTION_RUNNING">AUCTION_RUNNING</option>
            <option value="PAYOUT_PENDING">PAYOUT_PENDING</option>
            <option value="COMPLETED">COMPLETED</option>
            <option value="CLOSED">CLOSED</option>
          </select>
          <select className="cc-select" style={{ width: 140 }} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All Types</option>
            <option value="FIXED">FIXED</option>
            <option value="AUCTION">AUCTION</option>
          </select>
          <select
            className="cc-select"
            style={{ width: 140 }}
            value={chitFormat}
            onChange={(e) => setChitFormat(e.target.value)}
          >
            <option value="">All Formats</option>
            <option value="AUCTION">AUCTION</option>
            <option value="CF1">CF1</option>
            <option value="CF2">CF2</option>
          </select>
          <button type="button" className="cc-btn cc-btn-secondary" onClick={loadChits} disabled={loading}>
            Filter
          </button>
        </div>
      </div>

      <div className="cc-grid cc-grid-2">
        <div className="cc-panel">
          <h3 style={{ marginBottom: 12 }}>Groups ({chits.length})</h3>
          {loading ? (
            <div className="cc-empty">Loading chit groups...</div>
          ) : chits.length === 0 ? (
            <div className="cc-empty">No chit groups matched your filters.</div>
          ) : (
            <div className="cc-table-wrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Group</th>
                    <th>Organizer</th>
                    <th>Status</th>
                    <th>Roster</th>
                  </tr>
                </thead>
                <tbody>
                  {chits.map((c) => (
                    <tr
                      key={c.chit_id}
                      style={{
                        cursor: 'pointer',
                        background: selectedId === c.chit_id ? 'rgba(99, 102, 241, 0.14)' : undefined,
                      }}
                      onClick={() => openDetail(c.chit_id)}
                    >
                      <td>
                        <strong>{c.group_name}</strong>
                        <div className="cc-muted">
                          #{c.chit_id} · {c.type} ({c.chit_format})
                        </div>
                      </td>
                      <td>{c.organizer_name}</td>
                      <td>
                        <StatusPill value={c.group_status} />
                      </td>
                      <td>
                        {c.member_records_count}/{c.total_members} · {c.duration_months}m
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
            <div className="cc-empty">Select a chit group to inspect non-financial member participation.</div>
          ) : detailLoading ? (
            <div className="cc-empty">Loading participant roster...</div>
          ) : detail?.chit ? (
            <div className="cc-form">
              <div className="cc-header-row">
                <div>
                  <h3>{detail.chit.group_name}</h3>
                  <p className="cc-muted">
                    Organizer: {detail.chit.organizer_name} · Start: {formatDate(detail.chit.start_date)} ·{' '}
                    {detail.chit.duration_months} months
                  </p>
                </div>
                <StatusPill value={detail.chit.group_status} />
              </div>

              <h4>Participants ({detail.participants?.length || 0})</h4>
              {detail.participants?.length === 0 ? (
                <div className="cc-empty">No members recorded in this group yet.</div>
              ) : (
                <div className="cc-table-wrap">
                  <table className="cc-table">
                    <thead>
                      <tr>
                        <th>Member</th>
                        <th>Participation Status</th>
                        <th>Verification</th>
                        <th>Slot / Joined</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.participants.map((p) => (
                        <tr key={`${p.member_user_id}-${p.assigned_month}`}>
                          <td>
                            <strong>{p.member_name}</strong>
                            <div className="cc-muted">User #{p.member_user_id}</div>
                          </td>
                          <td>
                            <StatusPill value={p.participation_status} />
                          </td>
                          <td>
                            <StatusPill value={p.verification_status} />{' '}
                            <StatusPill value={p.account_status} />
                          </td>
                          <td>
                            Slot {p.assigned_month ?? '—'} · {formatDate(p.joined_at)}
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
