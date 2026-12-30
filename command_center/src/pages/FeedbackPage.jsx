import { useCallback, useEffect, useState } from 'react';
import { createFeedback, listFeedback, listSupportAssignees, updateFeedback } from '../api/platformApi';
import PermissionGate from '../components/PermissionGate';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, getApiError } from '../utils/format';

export default function FeedbackPage() {
  const { hasAnyPermission } = useAuth();
  const canLoadAssignees = hasAnyPermission('platform.support.read', 'platform.feedback.manage');
  const [items, setItems] = useState([]);
  const [assignees, setAssignees] = useState([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [sentiment, setSentiment] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [newForm, setNewForm] = useState({
    user_id: '',
    category: 'UX',
    rating: '4',
    sentiment: 'POSITIVE',
    source_channel: 'PHONE',
    summary: '',
    details: '',
  });

  const [selected, setSelected] = useState(null);
  const [triageForm, setTriageForm] = useState({
    status: 'REVIEWED',
    category: '',
    assigned_staff_id: '',
    resolution_note: '',
  });
  const [busy, setBusy] = useState(false);

  const loadFeedback = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const requests = [
        listFeedback({
          q: q.trim() || undefined,
          status: status || undefined,
          sentiment: sentiment || undefined,
        }),
      ];
      if (canLoadAssignees) {
        requests.push(listSupportAssignees());
      }
      const [fbRes, assigneeRes] = await Promise.all(requests);
      setItems(fbRes.data.feedback || []);
      if (assigneeRes) {
        setAssignees(assigneeRes.data.assignees || []);
      }
    } catch (err) {
      setError(getApiError(err, 'Unable to load feedback items.'));
    } finally {
      setLoading(false);
    }
  }, [q, status, sentiment, canLoadAssignees]);

  useEffect(() => {
    let active = true;
    const requests = [
      listFeedback({
        q: q.trim() || undefined,
        status: status || undefined,
        sentiment: sentiment || undefined,
      }),
    ];
    if (canLoadAssignees) {
      requests.push(listSupportAssignees());
    }
    Promise.all(requests)
      .then(([fbRes, assigneeRes]) => {
        if (!active) return;
        setItems(fbRes.data.feedback || []);
        if (assigneeRes) {
          setAssignees(assigneeRes.data.assignees || []);
        }
        setError('');
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load feedback items.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [q, status, sentiment, canLoadAssignees]);

  const selectRow = (row) => {
    setSelected(row);
    setTriageForm({
      status: row.status,
      category: row.category || 'GENERAL',
      assigned_staff_id: row.assigned_staff_id ? String(row.assigned_staff_id) : '',
      resolution_note: row.resolution_note || '',
    });
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await createFeedback({
        user_id: newForm.user_id ? Number(newForm.user_id) : undefined,
        category: newForm.category,
        rating: newForm.rating ? Number(newForm.rating) : undefined,
        sentiment: newForm.sentiment,
        source_channel: newForm.source_channel,
        summary: newForm.summary.trim(),
        details: newForm.details.trim(),
      });
      setCreateOpen(false);
      setNewForm({
        user_id: '',
        category: 'UX',
        rating: '4',
        sentiment: 'POSITIVE',
        source_channel: 'PHONE',
        summary: '',
        details: '',
      });
      setBanner('Customer feedback entry logged.');
      await loadFeedback();
    } catch (err) {
      setError(getApiError(err, 'Unable to create feedback entry.'));
    } finally {
      setBusy(false);
    }
  };

  const handleUpdate = async (e) => {
    e.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await updateFeedback(selected.feedback_id, {
        status: triageForm.status,
        category: triageForm.category.trim(),
        assigned_staff_id: triageForm.assigned_staff_id ? Number(triageForm.assigned_staff_id) : null,
        resolution_note: triageForm.resolution_note.trim(),
      });
      setBanner(`Feedback #${selected.feedback_id} updated.`);
      await loadFeedback();
    } catch (err) {
      setError(getApiError(err, 'Unable to update feedback entry.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>User Feedback Management</h1>
          <p className="cc-muted">Triage, categorize, and act on consumer product and service feedback.</p>
        </div>
        <PermissionGate permission="platform.feedback.manage">
          <button type="button" className="cc-btn" onClick={() => setCreateOpen(true)}>
            + Log Feedback Entry
          </button>
        </PermissionGate>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {banner && <div className="cc-alert cc-alert-success">{banner}</div>}

      <div className="cc-panel">
        <div className="cc-row">
          <input
            className="cc-input"
            style={{ flex: '1 1 220px' }}
            placeholder="Search summary, details, or user..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select className="cc-select" style={{ width: 160 }} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="NEW">NEW</option>
            <option value="REVIEWED">REVIEWED</option>
            <option value="ACTIONED">ACTIONED</option>
            <option value="CLOSED">CLOSED</option>
          </select>
          <select className="cc-select" style={{ width: 160 }} value={sentiment} onChange={(e) => setSentiment(e.target.value)}>
            <option value="">All Sentiments</option>
            <option value="POSITIVE">POSITIVE</option>
            <option value="NEUTRAL">NEUTRAL</option>
            <option value="NEGATIVE">NEGATIVE</option>
          </select>
          <button type="button" className="cc-btn cc-btn-secondary" onClick={loadFeedback}>
            Filter
          </button>
        </div>
      </div>

      <div className="cc-grid cc-grid-2">
        <div className="cc-panel">
          <h3 style={{ marginBottom: 12 }}>Feedback Queue ({items.length})</h3>
          {loading ? (
            <div className="cc-empty">Loading feedback...</div>
          ) : items.length === 0 ? (
            <div className="cc-empty">No feedback entries matched your filters.</div>
          ) : (
            <div className="cc-table-wrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Summary</th>
                    <th>Source / Rating</th>
                    <th>Sentiment</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => (
                    <tr
                      key={row.feedback_id}
                      style={{
                        cursor: 'pointer',
                        background: selected?.feedback_id === row.feedback_id ? 'rgba(99, 102, 241, 0.14)' : undefined,
                      }}
                      onClick={() => selectRow(row)}
                    >
                      <td>
                        <strong>{row.summary}</strong>
                        <div className="cc-muted">
                          #{row.feedback_id} · {row.category} · {row.user_name || 'Anonymous'}
                        </div>
                      </td>
                      <td>
                        {row.source_channel} {row.rating ? `· ${row.rating}/5` : ''}
                      </td>
                      <td>
                        <StatusPill value={row.sentiment} />
                      </td>
                      <td>
                        <StatusPill value={row.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="cc-panel">
          {!selected ? (
            <div className="cc-empty">Select a feedback entry to view full context or triage its status.</div>
          ) : (
            <div className="cc-form">
              <div className="cc-header-row">
                <div>
                  <h3>
                    #{selected.feedback_id}: {selected.summary}
                  </h3>
                  <p className="cc-muted">
                    Logged {formatDateTime(selected.created_at)} · Source: {selected.source_channel} ·{' '}
                    {selected.user_name || 'No user linked'}
                  </p>
                </div>
                <StatusPill value={selected.status} />
              </div>

              <div className="cc-code-box">{selected.details}</div>

              <PermissionGate permission="platform.feedback.manage">
                <form className="cc-form" onSubmit={handleUpdate}>
                  <div className="cc-grid cc-grid-2">
                    <div className="cc-field">
                      <label>Triage Status</label>
                      <select
                        className="cc-select"
                        value={triageForm.status}
                        onChange={(e) => setTriageForm({ ...triageForm, status: e.target.value })}
                      >
                        <option value="NEW">NEW</option>
                        <option value="REVIEWED">REVIEWED</option>
                        <option value="ACTIONED">ACTIONED</option>
                        <option value="CLOSED">CLOSED</option>
                      </select>
                    </div>
                    <div className="cc-field">
                      <label>Category</label>
                      <input
                        className="cc-input"
                        value={triageForm.category}
                        onChange={(e) => setTriageForm({ ...triageForm, category: e.target.value })}
                        required
                      />
                    </div>
                  </div>
                  {assignees.length > 0 && (
                    <div className="cc-field">
                      <label>Assigned Owner</label>
                      <select
                        className="cc-select"
                        value={triageForm.assigned_staff_id}
                        onChange={(e) => setTriageForm({ ...triageForm, assigned_staff_id: e.target.value })}
                      >
                        <option value="">Unassigned</option>
                        {assignees.map((a) => (
                          <option key={a.staff_id} value={a.staff_id}>
                            {a.name} ({a.role_key})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="cc-field">
                    <label>Resolution Note</label>
                    <textarea
                      className="cc-textarea"
                      value={triageForm.resolution_note}
                      onChange={(e) => setTriageForm({ ...triageForm, resolution_note: e.target.value })}
                    />
                  </div>
                  <button type="submit" className="cc-btn" disabled={busy}>
                    Save Feedback Triage
                  </button>
                </form>
              </PermissionGate>
            </div>
          )}
        </div>
      </div>

      {createOpen && (
        <div className="cc-modal-backdrop" role="dialog" aria-modal="true" aria-label="Log Feedback Entry">
          <form className="cc-modal cc-form" onSubmit={handleCreate}>
            <h3>Log Staff-Collected Feedback</h3>
            <div className="cc-grid cc-grid-2">
              <div className="cc-field">
                <label>User ID (Optional)</label>
                <input
                  className="cc-input"
                  type="number"
                  value={newForm.user_id}
                  onChange={(e) => setNewForm({ ...newForm, user_id: e.target.value })}
                />
              </div>
              <div className="cc-field">
                <label>Category</label>
                <input
                  className="cc-input"
                  value={newForm.category}
                  onChange={(e) => setNewForm({ ...newForm, category: e.target.value })}
                  required
                />
              </div>
            </div>
            <div className="cc-grid cc-grid-3">
              <div className="cc-field">
                <label>Rating (1-5)</label>
                <select
                  className="cc-select"
                  value={newForm.rating}
                  onChange={(e) => setNewForm({ ...newForm, rating: e.target.value })}
                >
                  <option value="">No Rating</option>
                  <option value="5">5</option>
                  <option value="4">4</option>
                  <option value="3">3</option>
                  <option value="2">2</option>
                  <option value="1">1</option>
                </select>
              </div>
              <div className="cc-field">
                <label>Sentiment</label>
                <select
                  className="cc-select"
                  value={newForm.sentiment}
                  onChange={(e) => setNewForm({ ...newForm, sentiment: e.target.value })}
                >
                  <option value="POSITIVE">POSITIVE</option>
                  <option value="NEUTRAL">NEUTRAL</option>
                  <option value="NEGATIVE">NEGATIVE</option>
                </select>
              </div>
              <div className="cc-field">
                <label>Source Channel</label>
                <select
                  className="cc-select"
                  value={newForm.source_channel}
                  onChange={(e) => setNewForm({ ...newForm, source_channel: e.target.value })}
                >
                  <option value="PHONE">PHONE</option>
                  <option value="IN_APP">IN_APP</option>
                  <option value="SUPPORT">SUPPORT</option>
                  <option value="EMAIL">EMAIL</option>
                  <option value="WHATSAPP">WHATSAPP</option>
                </select>
              </div>
            </div>
            <div className="cc-field">
              <label>Summary</label>
              <input
                className="cc-input"
                minLength={3}
                value={newForm.summary}
                onChange={(e) => setNewForm({ ...newForm, summary: e.target.value })}
                required
              />
            </div>
            <div className="cc-field">
              <label>Details</label>
              <textarea
                className="cc-textarea"
                minLength={5}
                value={newForm.details}
                onChange={(e) => setNewForm({ ...newForm, details: e.target.value })}
                required
              />
            </div>
            <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="cc-btn cc-btn-secondary" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="cc-btn" disabled={busy}>
                Save Feedback
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
