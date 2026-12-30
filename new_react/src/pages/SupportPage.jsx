import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useLanguage } from '../languageContext';
import { getRole, getToken } from '../utils/authStorage';
import AiAssistantChat from '../components/AiAssistantChat';
import SupportTicketPanel from '../components/SupportTicketPanel';
import '../components/AiAssistantWidget.css';

const supportEmail = import.meta.env.VITE_SUPPORT_EMAIL || 'saikumarramavath60@gmail.com';

const ISSUE_CATEGORIES = [
  'General question',
  'Login / Password',
  'KYC Verification',
  'Payments / Late fees',
  'Auctions / Bidding',
  'UPI / Bank Transfer',
];

export default function SupportPage() {
  const { t } = useLanguage();
  const location = useLocation();
  const authenticated = Boolean(getToken());
  const role = getRole();
  const canUseTickets = authenticated && ['MEMBER', 'ADMIN'].includes(role);

  const initialState = location.state || {};
  const [selectedOption, setSelectedOption] = useState(
    initialState.option === 'ticket' ? 'human' : 'ai'
  );
  const [prefillTicket, setPrefillTicket] = useState(initialState.prefillTicket || null);
  const [showEmailFallback, setShowEmailFallback] = useState(false);

  const [category, setCategory] = useState(ISSUE_CATEGORIES[0]);
  const [subject, setSubject] = useState('');
  const [reference, setReference] = useState('');
  const [body, setBody] = useState('');
  const [copied, setCopied] = useState(false);

  const formattedSubject = subject
    ? `[${category}] ${subject}`
    : `Smart Chit Fund support — ${category}`;

  const href = `mailto:${supportEmail}?subject=${encodeURIComponent(
    formattedSubject
  )}&body=${encodeURIComponent(
    `${body}\n\nCategory: ${category}\nReference: ${reference || 'Not provided'}`
  )}`;

  const handleEscalateToEmail = (lastQuestion) => {
    if (lastQuestion && !body.trim()) setBody(lastQuestion);
    if (lastQuestion && !subject.trim()) setSubject(lastQuestion.slice(0, 80));
    setSelectedOption('human');
    setShowEmailFallback(true);
  };

  const handleEscalateToTicket = (payload) => {
    setPrefillTicket(payload);
    setSelectedOption('human');
    setShowEmailFallback(false);
  };

  return (
    <main className="glass-container comm-page">
      <h1>{t('Support')}</h1>
      <p style={{ color: '#94a3b8', marginBottom: '1rem' }}>
        {t('Choose how you would like to resolve your issue:')}
      </p>

      <div className="support-options-grid" role="tablist" aria-label={t('Support options')}>
        <button
          type="button"
          role="tab"
          aria-selected={selectedOption === 'ai'}
          className={`support-option-card${selectedOption === 'ai' ? ' is-active' : ''}`}
          onClick={() => setSelectedOption('ai')}
        >
          <span className="support-option-badge">{t('Option 1 • Instant')}</span>
          <h2>{t('Ask Checkchit AI')}</h2>
          <p>{t('Solve minor doubts instantly—login, KYC, chit invitations, payments & auctions.')}</p>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={selectedOption === 'human'}
          className={`support-option-card${selectedOption === 'human' ? ' is-active' : ''}`}
          onClick={() => setSelectedOption('human')}
        >
          <span className="support-option-badge">{t('Option 2 • Human Team')}</span>
          <h2>{canUseTickets ? t('Support Tickets') : t('Email Support')}</h2>
          <p>
            {canUseTickets
              ? t('Submit and track support tickets directly in Checkchit or email our team.')
              : t('Send a detailed report with your transaction or group reference to our support team.')}
          </p>
        </button>
      </div>

      {selectedOption === 'ai' ? (
        <section className="glass-card" style={{ padding: 0, overflow: 'hidden' }}>
          <AiAssistantChat
            embedded
            onEscalateToEmail={handleEscalateToEmail}
            onEscalateToTicket={canUseTickets ? handleEscalateToTicket : undefined}
          />
        </section>
      ) : canUseTickets && !showEmailFallback ? (
        <>
          <SupportTicketPanel
            prefill={prefillTicket}
            onClearPrefill={() => setPrefillTicket(null)}
          />
          <div style={{ marginTop: '0.75rem' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowEmailFallback(true)}
            >
              {t('Prefer email? Use Email Support fallback')}
            </button>
          </div>
        </>
      ) : (
        <section className="glass-card">
          <div className="comm-section-heading">
            <h2>{t('Email us')}</h2>
            {canUseTickets && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowEmailFallback(false)}
              >
                {t('Back to Support Tickets')}
              </button>
            )}
          </div>
          <p>
            <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
          </p>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={async () => {
              await navigator.clipboard.writeText(supportEmail);
              setCopied(true);
            }}
          >
            {copied ? '✓ ' : ''}
            {t('Copy email')}
          </button>

          <label className="form-label" htmlFor="support-category">
            {t('Issue category')}
          </label>
          <select
            id="support-category"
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

          <label className="form-label" htmlFor="support-subject">
            {t('Subject')}
          </label>
          <input
            id="support-subject"
            className="form-input"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={120}
          />

          <label className="form-label" htmlFor="support-reference">
            {t('Transaction or group reference (optional)')}
          </label>
          <input
            id="support-reference"
            className="form-input"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            maxLength={100}
          />

          <label className="form-label" htmlFor="support-body">
            {t('Describe your issue')}
          </label>
          <textarea
            id="support-body"
            className="form-input"
            rows={5}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={1500}
          />

          <p>{t('Never include passwords, OTPs or full bank details.')}</p>
          <div className="comm-actions">
            <a className="btn btn-primary" href={href}>
              {t('Open email app')}
            </a>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setSelectedOption('ai')}
            >
              {t('Try Checkchit AI first')}
            </button>
          </div>
          <p style={{ marginTop: '0.85rem' }}>
            {t('Send the email from your email app to contact support.')}
          </p>
        </section>
      )}

      <div style={{ marginTop: '1rem' }}>
        <Link to="/">{t('Dashboard')}</Link>
      </div>
    </main>
  );
}
