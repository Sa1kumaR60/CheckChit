import { useCallback, useEffect, useState } from 'react';
import {
  createSupportTicket,
  getSupportTicket,
  listSupportTickets,
  replySupportTicket,
} from '../api/supportApi';
import { useLanguage } from '../languageContext';

const ISSUE_CATEGORIES = [
  'General question',
  'Login / Password',
  'KYC Verification',
  'Payments / Late fees',
  'Auctions / Bidding',
  'UPI / Bank Transfer',
];

export default function SupportTicketPanel({ prefill = null, onClearPrefill }) {
  const { t } = useLanguage();
  const [tickets, setTickets] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedTicketId, setSelectedTicketId] = useState(null);
  const [ticketDetail, setTicketDetail] = useState(null);

  const [category, setCategory] = useState(prefill?.category || ISSUE_CATEGORIES[0]);
  const [priority, setPriority] = useState('MEDIUM');
  const [referenceCode, setReferenceCode] = useState('');
  const [subject, setSubject] = useState(prefill?.subject || '');
  const [description, setDescription] = useState(prefill?.description || '');
  const [parentTicketId, setParentTicketId] = useState(null);
  const [attachTurns, setAttachTurns] = useState(Boolean(prefill?.selectedMessages?.length));
  const [submitting, setSubmitting] = useState(false);
  const [formMsg, setFormMsg] = useState('');
  const [formError, setFormError] = useState('');

  const [replyText, setReplyText] = useState('');
  const [replying, setReplying] = useState(false);

  useEffect(() => {
    if (!prefill) return;
    if (prefill.category) setCategory(prefill.category);
    if (prefill.subject) setSubject(prefill.subject);
    if (prefill.description) setDescription(prefill.description);
    setAttachTurns(Boolean(prefill.selectedMessages?.length));
  }, [prefill]);

  const loadTickets = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await listSupportTickets({ limit: 25 });
      setTickets(Array.isArray(res.data?.tickets) ? res.data.tickets : []);
    } catch {
      setTickets([]);
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  const openTicketDetail = async (ticketId) => {
    setSelectedTicketId(ticketId);
    try {
      const res = await getSupportTicket(ticketId);
      setTicketDetail(res.data);
    } catch {
      setTicketDetail(null);
    }
  };

  const handleSubmitTicket = async (e) => {
    e.preventDefault();
    setFormError('');
    setFormMsg('');
    setSubmitting(true);
    try {
      const res = await createSupportTicket({
        category,
        priority,
        referenceCode: referenceCode.trim() || null,
        subject,
        description,
        aiConversationId: prefill?.aiConversationId || null,
        selectedMessages: attachTurns ? prefill?.selectedMessages || null : null,
        parentTicketId,
      });
      const created = res.data?.ticket;
      setFormMsg(`${t('Ticket created')}: ${created?.ticket_code}`);
      setSubject('');
      setDescription('');
      setReferenceCode('');
      setParentTicketId(null);
      setAttachTurns(false);
      if (onClearPrefill) onClearPrefill();
      await loadTickets();
      if (created?.ticket_id) await openTicketDetail(created.ticket_id);
    } catch (err) {
      setFormError(err.response?.data?.message || 'Unable to submit support ticket.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReplySubmit = async (e) => {
    e.preventDefault();
    if (!selectedTicketId || !replyText.trim() || replying) return;
    setReplying(true);
    try {
      await replySupportTicket(selectedTicketId, replyText.trim());
      setReplyText('');
      await openTicketDetail(selectedTicketId);
      await loadTickets();
    } catch (err) {
      setFormError(err.response?.data?.message || 'Unable to send reply.');
    } finally {
      setReplying(false);
    }
  };

  const startFollowUp = (ticket) => {
    setParentTicketId(ticket.ticket_id);
    setCategory(ticket.category || ISSUE_CATEGORIES[0]);
    setSubject(`Follow-up to ${ticket.ticket_code}: ${ticket.subject}`.slice(0, 140));
    setDescription('');
    setSelectedTicketId(null);
    setTicketDetail(null);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <section className="glass-card">
        <h2>{parentTicketId ? t('Create follow-up ticket') : t('Create Support Ticket')}</h2>
        {prefill && (
          <p style={{ color: '#bae6fd', fontSize: '0.88rem', marginTop: '0.35rem' }}>
            {t('Review and confirm your details below before submitting to human support.')}
          </p>
        )}
        {formError && (
          <div className="alert alert-danger" style={{ marginTop: '0.75rem' }}>
            {formError}
          </div>
        )}
        {formMsg && (
          <div className="alert alert-success" style={{ marginTop: '0.75rem' }}>
            {formMsg}
          </div>
        )}

        <form onSubmit={handleSubmitTicket}>
          <div className="comm-grid">
            <div>
              <label className="form-label" htmlFor="ticket-category">
                {t('Issue category')}
              </label>
              <select
                id="ticket-category"
                className="form-input"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                {ISSUE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {t(cat)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label" htmlFor="ticket-priority">
                {t('Priority')}
              </label>
              <select
                id="ticket-priority"
                className="form-input"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                <option value="LOW">LOW</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="HIGH">HIGH</option>
              </select>
            </div>
          </div>

          <label className="form-label" htmlFor="ticket-reference">
            {t('Transaction or group reference (optional)')}
          </label>
          <input
            id="ticket-reference"
            className="form-input"
            value={referenceCode}
            onChange={(e) => setReferenceCode(e.target.value)}
            maxLength={100}
            placeholder="e.g. TX-123456 or Chit #4"
          />

          <label className="form-label" htmlFor="ticket-subject">
            {t('Subject')}
          </label>
          <input
            id="ticket-subject"
            className="form-input"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={150}
            required
          />

          <label className="form-label" htmlFor="ticket-description">
            {t('Describe your issue')}
          </label>
          <textarea
            id="ticket-description"
            className="form-input"
            rows={4}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={2000}
            required
          />

          {prefill?.selectedMessages?.length > 0 && (
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.75rem', fontSize: '0.88rem' }}>
              <input
                type="checkbox"
                checked={attachTurns}
                onChange={(e) => setAttachTurns(e.target.checked)}
              />
              {t('Attach redacted summary of the relevant AI messages')} ({prefill.selectedMessages.length})
            </label>
          )}

          <p style={{ marginTop: '0.6rem', fontSize: '0.82rem', color: '#94a3b8' }}>
            {t('Never include passwords, OTPs or full bank details.')}
          </p>

          <div className="comm-actions">
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? t('Sending…') : t('Confirm & Submit Ticket')}
            </button>
            {parentTicketId && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setParentTicketId(null)}
              >
                {t('Cancel')}
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="glass-card">
        <div className="comm-section-heading">
          <h2>{t('My Support Tickets')}</h2>
          <button type="button" className="btn btn-secondary" onClick={loadTickets}>
            ↺ {t('Refresh')}
          </button>
        </div>

        {loadingList ? (
          <p style={{ color: '#94a3b8' }}>{t('Loading…')}</p>
        ) : tickets.length === 0 ? (
          <p style={{ color: '#94a3b8' }}>{t('No support tickets submitted yet.')}</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', marginTop: '0.75rem' }}>
            {tickets.map((tk) => (
              <button
                key={tk.ticket_id}
                type="button"
                className={`support-option-card${Number(selectedTicketId) === Number(tk.ticket_id) ? ' is-active' : ''}`}
                onClick={() => openTicketDetail(tk.ticket_id)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <strong>{tk.ticket_code} — {tk.subject}</strong>
                  <span className="support-option-badge">{tk.status} • {tk.priority}</span>
                </div>
                <p>{tk.category} • {new Date(tk.updated_at).toLocaleString()}</p>
              </button>
            ))}
          </div>
        )}

        {ticketDetail && (
          <div style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid #334155' }}>
            <div className="comm-section-heading">
              <h3>{ticketDetail.ticket.ticket_code}: {ticketDetail.ticket.subject}</h3>
              <span className="support-option-badge">{ticketDetail.ticket.status}</span>
            </div>
            <p style={{ marginTop: '0.5rem', whiteSpace: 'pre-wrap' }}>{ticketDetail.ticket.description}</p>
            {ticketDetail.ticket.reference_code && (
              <p style={{ fontSize: '0.84rem', color: '#94a3b8', marginTop: '0.3rem' }}>
                Reference: {ticketDetail.ticket.reference_code}
              </p>
            )}

            {Array.isArray(ticketDetail.messages) && ticketDetail.messages.length > 0 && (
              <div style={{ marginTop: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {ticketDetail.messages.map((m) => (
                  <div
                    key={m.id}
                    className={`chat-message ${m.sender_role === 'SUPPORT_ADMIN' ? 'chat-announcement' : 'chat-own'}`}
                    style={{ margin: 0 }}
                  >
                    <div className="chat-message-meta">
                      <strong>{m.sender_name}</strong>
                      <span>{m.sender_role}</span>
                      <time>{new Date(m.created_at).toLocaleString()}</time>
                    </div>
                    <div className="chat-text">{m.message}</div>
                  </div>
                ))}
              </div>
            )}

            {ticketDetail.ticket.status === 'RESOLVED' ? (
              <div className="comm-actions">
                <p style={{ color: '#94a3b8', fontSize: '0.88rem' }}>
                  {t('This ticket is resolved. If you still need help, open a follow-up ticket.')}
                </p>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => startFollowUp(ticketDetail.ticket)}
                >
                  {t('Create follow-up ticket')}
                </button>
              </div>
            ) : (
              <form onSubmit={handleReplySubmit} style={{ marginTop: '0.85rem' }}>
                <label className="form-label" htmlFor="ticket-reply">
                  {t('Reply')}
                </label>
                <textarea
                  id="ticket-reply"
                  className="form-input"
                  rows={2}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  maxLength={2000}
                  required
                />
                <div className="comm-actions">
                  <button type="submit" className="btn btn-primary" disabled={replying || !replyText.trim()}>
                    {replying ? t('Sending…') : t('Send')}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
