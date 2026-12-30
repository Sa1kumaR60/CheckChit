import { useCallback, useEffect, useState } from 'react';
import {
  addTicketInternalNote,
  assignSupportTicket,
  getSupportTicketDetail,
  listSupportAssignees,
  listSupportTickets,
  listTicketInternalNotes,
  replySupportTicket,
  updateSupportTicketStatus,
} from '../api/platformApi';
import PermissionGate from '../components/PermissionGate';
import StatusPill from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, getApiError } from '../utils/format';

export default function SupportPage() {
  const { hasPermission } = useAuth();
  const canInternalNotes = hasPermission('platform.support.internal_note');
  const canReply = hasPermission('platform.support.reply');

  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [tickets, setTickets] = useState([]);
  const [assignees, setAssignees] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [internalNotes, setInternalNotes] = useState([]);
  const [detailLoading, setDetailLoading] = useState(false);

  const [replyText, setReplyText] = useState('');
  const [replyNextStatus, setReplyNextStatus] = useState('');
  const [noteText, setNoteText] = useState('');
  const [busy, setBusy] = useState(false);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [queueRes, assigneesRes] = await Promise.all([
        listSupportTickets({
          q: q.trim() || undefined,
          status: statusFilter || undefined,
          priority: priorityFilter || undefined,
          limit: 50,
        }),
        listSupportAssignees(),
      ]);
      setTickets(queueRes.data.tickets || []);
      setAssignees(assigneesRes.data.assignees || []);
    } catch (err) {
      setError(getApiError(err, 'Unable to load support queue.'));
    } finally {
      setLoading(false);
    }
  }, [q, statusFilter, priorityFilter]);

  useEffect(() => {
    let active = true;
    Promise.all([
      listSupportTickets({
        q: q.trim() || undefined,
        status: statusFilter || undefined,
        priority: priorityFilter || undefined,
        limit: 50,
      }),
      listSupportAssignees(),
    ])
      .then(([queueRes, assigneesRes]) => {
        if (!active) return;
        setTickets(queueRes.data.tickets || []);
        setAssignees(assigneesRes.data.assignees || []);
        setError('');
      })
      .catch((err) => {
        if (active) setError(getApiError(err, 'Unable to load support queue.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [q, statusFilter, priorityFilter]);

  const openTicket = useCallback(
    async (ticketId) => {
      setSelectedId(ticketId);
      setDetailLoading(true);
      setError('');
      try {
        const requests = [getSupportTicketDetail(ticketId)];
        if (canInternalNotes) {
          requests.push(listTicketInternalNotes(ticketId));
        }
        const [ticketRes, notesRes] = await Promise.all(requests);
        setDetail(ticketRes.data);
        setReplyNextStatus(ticketRes.data?.ticket?.status || 'IN_PROGRESS');
        if (notesRes) {
          setInternalNotes(notesRes.data.notes || []);
        } else {
          setInternalNotes([]);
        }
      } catch (err) {
        setError(getApiError(err, 'Unable to load ticket details.'));
      } finally {
        setDetailLoading(false);
      }
    },
    [canInternalNotes]
  );

  const handleAssignChange = async (staffId) => {
    if (!selectedId) return;
    setError('');
    setBanner('');
    try {
      const res = await assignSupportTicket(selectedId, {
        assigned_staff_id: staffId ? Number(staffId) : null,
        reason: 'Updated assignment in Command Center queue',
      });
      setDetail(res.data);
      setBanner('Ticket assignment updated.');
      await loadQueue();
    } catch (err) {
      setError(getApiError(err, 'Unable to update ticket assignment.'));
    }
  };

  const handleStatusChange = async (nextStatus) => {
    if (!selectedId || !nextStatus) return;
    setError('');
    setBanner('');
    try {
      const res = await updateSupportTicketStatus(selectedId, {
        status: nextStatus,
        reason: 'Status updated via Support Workspace',
      });
      setDetail(res.data);
      setReplyNextStatus(res.data.ticket.status);
      setBanner(`Ticket transitioned to ${nextStatus}.`);
      await loadQueue();
    } catch (err) {
      setError(getApiError(err, 'Unable to update ticket status.'));
    }
  };

  const handlePublicReply = async (e) => {
    e.preventDefault();
    if (!selectedId || !replyText.trim()) return;
    setBusy(true);
    setError('');
    setBanner('');
    try {
      const res = await replySupportTicket(selectedId, {
        message: replyText.trim(),
        status: replyNextStatus || undefined,
      });
      setDetail(res.data);
      setReplyText('');
      setBanner('Customer-visible public reply posted.');
      await loadQueue();
    } catch (err) {
      setError(getApiError(err, 'Unable to send public reply.'));
    } finally {
      setBusy(false);
    }
  };

  const handleAddInternalNote = async (e) => {
    e.preventDefault();
    if (!selectedId || !noteText.trim()) return;
    setBusy(true);
    setError('');
    setBanner('');
    try {
      await addTicketInternalNote(selectedId, { note_text: noteText.trim() });
      setNoteText('');
      setBanner('Staff-only internal note recorded (never visible to consumers).');
      await openTicket(selectedId);
    } catch (err) {
      setError(getApiError(err, 'Unable to save internal note.'));
    } finally {
      setBusy(false);
    }
  };

  const t = detail?.ticket;

  return (
    <>
      <div className="cc-header-row">
        <div>
          <h1>Support Operations Queue</h1>
          <p className="cc-muted">
            Public ticket resolution is strictly isolated from amber Staff-Only Internal Notes.
          </p>
        </div>
      </div>

      {error && <div className="cc-alert cc-alert-error">{error}</div>}
      {banner && <div className="cc-alert cc-alert-success">{banner}</div>}

      <div className="cc-panel">
        <div className="cc-row">
          <input
            className="cc-input"
            style={{ flex: '1 1 220px' }}
            placeholder="Search ticket code, subject, or user name..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select className="cc-select" style={{ width: 160 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="OPEN">OPEN</option>
            <option value="IN_PROGRESS">IN_PROGRESS</option>
            <option value="RESOLVED">RESOLVED</option>
          </select>
          <select className="cc-select" style={{ width: 150 }} value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)}>
            <option value="">All Priorities</option>
            <option value="HIGH">HIGH</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="LOW">LOW</option>
          </select>
          <button type="button" className="cc-btn cc-btn-secondary" onClick={loadQueue}>
            Filter
          </button>
        </div>
      </div>

      <div className="cc-grid cc-grid-2">
        <div className="cc-panel">
          <h3 style={{ marginBottom: 12 }}>Tickets ({tickets.length})</h3>
          {loading ? (
            <div className="cc-empty">Loading support tickets...</div>
          ) : tickets.length === 0 ? (
            <div className="cc-empty">No support tickets match your filters.</div>
          ) : (
            <div className="cc-table-wrap">
              <table className="cc-table">
                <thead>
                  <tr>
                    <th>Ticket</th>
                    <th>Requester</th>
                    <th>Status / Priority</th>
                    <th>Assignee</th>
                  </tr>
                </thead>
                <tbody>
                  {tickets.map((row) => (
                    <tr
                      key={row.ticket_id}
                      style={{
                        cursor: 'pointer',
                        background: selectedId === row.ticket_id ? 'rgba(99, 102, 241, 0.14)' : undefined,
                      }}
                      onClick={() => openTicket(row.ticket_id)}
                    >
                      <td>
                        <strong>{row.subject}</strong>
                        <div className="cc-muted">
                          {row.ticket_code} · {row.category}
                        </div>
                      </td>
                      <td>
                        <div>{row.requester_name}</div>
                        <div className="cc-muted">{row.user_role}</div>
                      </td>
                      <td>
                        <StatusPill value={row.status} /> <StatusPill value={row.priority} />
                      </td>
                      <td>{row.assigned_staff_name || 'Unassigned'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="cc-form">
          {!selectedId ? (
            <div className="cc-panel cc-empty">Select a ticket to view the conversation and triage notes.</div>
          ) : detailLoading ? (
            <div className="cc-panel cc-empty">Loading ticket workspace...</div>
          ) : t ? (
            <>
              <div className="cc-panel cc-form">
                <div className="cc-header-row">
                  <div>
                    <h3>
                      {t.ticket_code}: {t.subject}
                    </h3>
                    <p className="cc-muted">
                      {t.requester_name} ({t.user_role}) · Contact: {t.requester_email || t.requester_phone || 'Masked'} · Category: {t.category}
                    </p>
                  </div>
                  <div className="cc-row">
                    <StatusPill value={t.status} />
                    <StatusPill value={t.priority} />
                  </div>
                </div>

                {canReply && (
                  <div className="cc-row">
                    <div className="cc-field" style={{ flex: '1 1 180px' }}>
                      <label>Assigned Staff</label>
                      <select
                        className="cc-select"
                        value={t.assigned_staff_id || ''}
                        onChange={(e) => handleAssignChange(e.target.value)}
                      >
                        <option value="">Unassigned</option>
                        {assignees.map((a) => (
                          <option key={a.staff_id} value={a.staff_id}>
                            {a.name} ({a.role_key})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="cc-field" style={{ flex: '1 1 160px' }}>
                      <label>Ticket Status</label>
                      <select
                        className="cc-select"
                        value={t.status}
                        onChange={(e) => handleStatusChange(e.target.value)}
                      >
                        <option value="OPEN">OPEN</option>
                        <option value="IN_PROGRESS">IN_PROGRESS</option>
                        <option value="RESOLVED">RESOLVED</option>
                      </select>
                    </div>
                  </div>
                )}

                <div className="cc-code-box">
                  <strong>Initial Description:</strong>
                  <div style={{ marginTop: 4 }}>{t.description}</div>
                  {t.reference_code && (
                    <div className="cc-muted" style={{ marginTop: 6 }}>
                      Reference Code: {t.reference_code}
                    </div>
                  )}
                </div>

                <h4>Customer-Visible Public Thread ({detail.messages?.length || 0})</h4>
                <div className="cc-form">
                  {(detail.messages || []).length === 0 ? (
                    <div className="cc-muted">No public replies yet.</div>
                  ) : (
                    detail.messages.map((msg) => (
                      <div key={msg.id} className="cc-code-box">
                        <div className="cc-header-row" style={{ marginBottom: 4 }}>
                          <strong>
                            {msg.sender_name}{' '}
                            <span className="cc-pill cc-pill-info">{msg.sender_role}</span>
                          </strong>
                          <span className="cc-muted">{formatDateTime(msg.created_at)}</span>
                        </div>
                        <div>{msg.message}</div>
                      </div>
                    ))
                  )}
                </div>

                <PermissionGate permission="platform.support.reply">
                  <form className="cc-form" onSubmit={handlePublicReply}>
                    <div className="cc-field">
                      <label htmlFor="cc-public-reply">Send Customer-Visible Reply</label>
                      <textarea
                        id="cc-public-reply"
                        className="cc-textarea"
                        placeholder="Write a clear response visible to the customer..."
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        required
                      />
                    </div>
                    <div className="cc-row" style={{ justifyContent: 'space-between' }}>
                      <select
                        className="cc-select"
                        style={{ width: 170 }}
                        value={replyNextStatus}
                        onChange={(e) => setReplyNextStatus(e.target.value)}
                      >
                        <option value="OPEN">Keep OPEN</option>
                        <option value="IN_PROGRESS">Mark IN_PROGRESS</option>
                        <option value="RESOLVED">Mark RESOLVED</option>
                      </select>
                      <button type="submit" className="cc-btn" disabled={busy}>
                        Post Public Reply
                      </button>
                    </div>
                  </form>
                </PermissionGate>
              </div>

              <PermissionGate permission="platform.support.internal_note">
                <div className="cc-panel-amber cc-form">
                  <div className="cc-header-row">
                    <h3>Staff-Only Internal Notes</h3>
                    <span className="cc-pill cc-pill-warning">NEVER EXPOSED TO CONSUMERS</span>
                  </div>
                  {internalNotes.length === 0 ? (
                    <div className="cc-muted">No internal notes attached to this ticket yet.</div>
                  ) : (
                    internalNotes.map((note) => (
                      <div key={note.note_id} className="cc-code-box">
                        <div className="cc-header-row" style={{ marginBottom: 4 }}>
                          <strong>
                            {note.author_name} ({note.author_role_key})
                          </strong>
                          <span className="cc-muted">{formatDateTime(note.created_at)}</span>
                        </div>
                        <div>{note.note_text}</div>
                      </div>
                    ))
                  )}
                  <form className="cc-form" onSubmit={handleAddInternalNote}>
                    <div className="cc-field">
                      <label htmlFor="cc-internal-note">Add Internal Staff Note</label>
                      <textarea
                        id="cc-internal-note"
                        className="cc-textarea"
                        placeholder="Private escalation or triage context (hidden from user/organizer)..."
                        value={noteText}
                        onChange={(e) => setNoteText(e.target.value)}
                        required
                      />
                    </div>
                    <div className="cc-row" style={{ justifyContent: 'flex-end' }}>
                      <button type="submit" className="cc-btn cc-btn-secondary" disabled={busy}>
                        Save Staff-Only Note
                      </button>
                    </div>
                  </form>
                </div>
              </PermissionGate>
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}
