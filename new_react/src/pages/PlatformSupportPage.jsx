import { useCallback, useEffect, useState } from 'react';
import {
  assignSupportTicket,
  getSupportTicket,
  listSupportAgents,
  listSupportTickets,
  replySupportTicket,
  updateSupportTicketStatus,
} from '../api/supportApi';
import { useLanguage } from '../languageContext';

export default function PlatformSupportPage() {
  const { t } = useLanguage();
  const [tickets, setTickets] = useState([]);
  const [agents, setAgents] = useState([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [selected, setSelected] = useState(null);
  const [reply, setReply] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const loadQueue = useCallback(async () => {
    try {
      const [tRes, aRes] = await Promise.all([
        listSupportTickets({
          ...(statusFilter ? { status: statusFilter } : {}),
          ...(priorityFilter ? { priority: priorityFilter } : {}),
          limit: 50,
        }),
        listSupportAgents(),
      ]);
      setTickets(Array.isArray(tRes.data?.tickets) ? tRes.data.tickets : []);
      setAgents(Array.isArray(aRes.data?.agents) ? aRes.data.agents : []);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to load support queue.');
    }
  }, [statusFilter, priorityFilter]);

  useEffect(() => {
    let active = true;
    Promise.all([
      listSupportTickets({
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(priorityFilter ? { priority: priorityFilter } : {}),
        limit: 50,
      }),
      listSupportAgents(),
    ])
      .then(([tRes, aRes]) => {
        if (!active) return;
        setTickets(Array.isArray(tRes.data?.tickets) ? tRes.data.tickets : []);
        setAgents(Array.isArray(aRes.data?.agents) ? aRes.data.agents : []);
      })
      .catch((err) => {
        if (active) setError(err.response?.data?.message || 'Unable to load support queue.');
      });
    return () => {
      active = false;
    };
  }, [statusFilter, priorityFilter]);

  const openTicket = async (ticketId) => {
    setError('');
    try {
      const res = await getSupportTicket(ticketId);
      setSelected(res.data);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to load ticket details.');
    }
  };

  const handleAssign = async (assignedSupportId) => {
    if (!selected) return;
    try {
      await assignSupportTicket(selected.ticket.ticket_id, {
        assignedSupportId: assignedSupportId ? Number(assignedSupportId) : null,
        reason: reason.trim() || null,
      });
      setReason('');
      await openTicket(selected.ticket.ticket_id);
      await loadQueue();
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to assign ticket.');
    }
  };

  const handleStatusChange = async (status) => {
    if (!selected) return;
    try {
      await updateSupportTicketStatus(selected.ticket.ticket_id, {
        status,
        reason: reason.trim() || null,
      });
      setReason('');
      await openTicket(selected.ticket.ticket_id);
      await loadQueue();
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to update ticket status.');
    }
  };

  const handleReply = async (e) => {
    e.preventDefault();
    if (!selected || !reply.trim()) return;
    try {
      await replySupportTicket(selected.ticket.ticket_id, reply.trim());
      setReply('');
      await openTicket(selected.ticket.ticket_id);
      await loadQueue();
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to send reply.');
    }
  };

  return (
    <main className="glass-container comm-page">
      <h1>{t('Platform Support Console')}</h1>
      {error && <div className="alert alert-danger">{error}</div>}

      <section className="glass-card">
        <div className="comm-section-heading">
          <h2>{t('Ticket Queue')}</h2>
          <div className="comm-actions">
            <select className="form-input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
              <option value="">All Statuses</option>
              <option value="OPEN">OPEN</option>
              <option value="IN_PROGRESS">IN_PROGRESS</option>
              <option value="RESOLVED">RESOLVED</option>
            </select>
            <select className="form-input" value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)} aria-label="Filter by priority">
              <option value="">All Priorities</option>
              <option value="HIGH">HIGH</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="LOW">LOW</option>
            </select>
            <button type="button" className="btn btn-secondary" onClick={loadQueue}>↺ {t('Refresh')}</button>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', marginTop: '1rem' }}>
          {tickets.length === 0 ? (
            <p style={{ color: '#94a3b8' }}>No matching tickets.</p>
          ) : (
            tickets.map((tk) => (
              <button
                key={tk.ticket_id}
                type="button"
                className={`support-option-card${selected?.ticket?.ticket_id === tk.ticket_id ? ' is-active' : ''}`}
                onClick={() => openTicket(tk.ticket_id)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <strong>{tk.ticket_code} — {tk.subject}</strong>
                  <span className="support-option-badge">{tk.status} • {tk.priority}</span>
                </div>
                <p>
                  {tk.requester_name} ({tk.user_role}) • {tk.category} • Assigned: {tk.assignee_name || 'Unassigned'}
                </p>
              </button>
            ))
          )}
        </div>
      </section>

      {selected && (
        <section className="glass-card">
          <div className="comm-section-heading">
            <h2>{selected.ticket.ticket_code} — {selected.ticket.subject}</h2>
            <span className="support-option-badge">{selected.ticket.status}</span>
          </div>
          <p style={{ color: '#94a3b8', fontSize: '0.88rem', marginTop: '0.35rem' }}>
            Requester: {selected.ticket.requester_name} ({selected.ticket.user_role}) • Category: {selected.ticket.category}
            {selected.ticket.reference_code ? ` • Ref: ${selected.ticket.reference_code}` : ''}
          </p>
          <p style={{ marginTop: '0.75rem', whiteSpace: 'pre-wrap' }}>{selected.ticket.description}</p>

          {Array.isArray(selected.ticket.attached_transcript) && selected.ticket.attached_transcript.length > 0 && (
            <div className="chat-pins" style={{ marginTop: '0.9rem' }}>
              <strong>Attached AI Conversation Summary:</strong>
              {selected.ticket.attached_transcript.map((m, idx) => (
                <p key={idx} style={{ fontSize: '0.84rem', marginTop: '0.35rem' }}>
                  <strong>{m.role}:</strong> {m.content}
                </p>
              ))}
            </div>
          )}

          <div className="comm-grid" style={{ marginTop: '1rem' }}>
            <div>
              <label className="form-label" htmlFor="assign-agent">Assign Support Admin</label>
              <select
                id="assign-agent"
                className="form-input"
                value={selected.ticket.assigned_support_id || ''}
                onChange={(e) => handleAssign(e.target.value)}
              >
                <option value="">Unassigned</option>
                {agents.map((ag) => (
                  <option key={ag.user_id} value={ag.user_id}>
                    {ag.name} ({ag.email})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label" htmlFor="status-reason">Change Reason (optional)</label>
              <input
                id="status-reason"
                className="form-input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={255}
                placeholder="Reason for status/assignment audit"
              />
            </div>
          </div>

          <div className="comm-actions">
            {['OPEN', 'IN_PROGRESS', 'RESOLVED'].map((st) => (
              <button
                key={st}
                type="button"
                className={`btn ${selected.ticket.status === st ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => handleStatusChange(st)}
              >
                Set {st}
              </button>
            ))}
          </div>

          <h3 style={{ marginTop: '1.25rem' }}>Messages</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.5rem' }}>
            {selected.messages.map((m) => (
              <div key={m.id} className={`chat-message ${m.sender_role === 'SUPPORT_ADMIN' ? 'chat-announcement' : ''}`} style={{ margin: 0 }}>
                <div className="chat-message-meta">
                  <strong>{m.sender_name}</strong>
                  <span>{m.sender_role}</span>
                  <time>{new Date(m.created_at).toLocaleString()}</time>
                </div>
                <div className="chat-text">{m.message}</div>
              </div>
            ))}
          </div>

          <form onSubmit={handleReply} style={{ marginTop: '0.85rem' }}>
            <label className="form-label" htmlFor="admin-ticket-reply">Reply to Requester</label>
            <textarea
              id="admin-ticket-reply"
              className="form-input"
              rows={3}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              maxLength={2000}
              required
            />
            <div className="comm-actions">
              <button type="submit" className="btn btn-primary">{t('Send')}</button>
            </div>
          </form>

          <h3 style={{ marginTop: '1.25rem' }}>Audit History (Immutable)</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginTop: '0.5rem', fontSize: '0.82rem', color: '#94a3b8' }}>
            {selected.auditLogs.map((log) => (
              <div key={log.id}>
                [{new Date(log.created_at).toLocaleString()}] <strong>{log.event_type}</strong> by {log.actor_name}
                {log.previous_status || log.new_status ? ` (${log.previous_status || '-'} → ${log.new_status || '-'})` : ''}
                {log.reason ? ` — ${log.reason}` : ''}
              </div>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
