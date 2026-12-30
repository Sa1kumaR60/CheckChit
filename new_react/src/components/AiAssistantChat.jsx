import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  clearAiConversations,
  deleteAiConversation,
  getAiConversation,
  getAiSuggestions,
  listAiConversations,
  renameAiConversation,
  sendAiMessage,
} from '../api/aiApi';
import { getRole, getToken } from '../utils/authStorage';
import { useLanguage } from '../languageContext';
import AiConversationDrawer from './AiConversationDrawer';

const WELCOME_MESSAGE = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Hi! I am Checkchit AI. Ask me any question about using the website—like login, KYC verification, joining chits, paying installments, or live auctions.',
  actions: [],
};

export default function AiAssistantChat({
  embedded = false,
  onClose,
  onEscalateToEmail,
  onEscalateToTicket,
  onHeaderPointerDown,
  isDragging = false,
}) {
  const { locale, t } = useLanguage();
  const location = useLocation();
  const navigate = useNavigate();

  const [authenticated, setAuthenticated] = useState(() => Boolean(getToken()));
  const [userRole, setUserRole] = useState(() => getRole());
  const [messages, setMessages] = useState([WELCOME_MESSAGE]);
  const [conversationId, setConversationId] = useState(null);
  const [conversationTitle, setConversationTitle] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [drawerCursor, setDrawerCursor] = useState(null);
  const [drawerHasMore, setDrawerHasMore] = useState(false);
  const [drawerLoading, setDrawerLoading] = useState(false);

  const [suggestions, setSuggestions] = useState([]);
  const [suggestedTicket, setSuggestedTicket] = useState(null);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [providerConfigured, setProviderConfigured] = useState(false);

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    const syncAuth = () => {
      const authed = Boolean(getToken());
      setAuthenticated(authed);
      setUserRole(getRole());
      if (!authed) {
        setConversationId(null);
        setConversationTitle('');
        setConversations([]);
        setDrawerOpen(false);
      }
    };
    window.addEventListener('auth-changed', syncAuth);
    return () => window.removeEventListener('auth-changed', syncAuth);
  }, []);

  useEffect(() => {
    let active = true;
    getAiSuggestions(location.pathname)
      .then((res) => {
        if (!active) return;
        setSuggestions(Array.isArray(res.data?.suggestions) ? res.data.suggestions : []);
        setProviderConfigured(Boolean(res.data?.providerConfigured));
      })
      .catch(() => {
        if (active) setSuggestions([]);
      });
    return () => {
      active = false;
    };
  }, [location.pathname, authenticated]);

  const loadConversations = useCallback(
    async ({ append = false, cursor = null } = {}) => {
      if (!authenticated) return;
      setDrawerLoading(true);
      try {
        const res = await listAiConversations({ limit: 20, cursor });
        const list = Array.isArray(res.data?.conversations) ? res.data.conversations : [];
        setConversations((prev) => (append ? [...prev, ...list] : list));
        setDrawerCursor(res.data?.nextCursor || null);
        setDrawerHasMore(Boolean(res.data?.hasMore));
      } catch {
        // Ignore transient history fetch errors
      } finally {
        setDrawerLoading(false);
      }
    },
    [authenticated]
  );

  useEffect(() => {
    if (drawerOpen && authenticated) {
      void loadConversations();
    }
  }, [drawerOpen, authenticated, loadConversations]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  useEffect(() => {
    if (!embedded) {
      inputRef.current?.focus();
    }
  }, [embedded]);

  const handleNewChat = () => {
    setConversationId(null);
    setConversationTitle('');
    setMessages([WELCOME_MESSAGE]);
    setDrawerOpen(false);
  };

  const handleSelectConversation = async (id) => {
    try {
      const res = await getAiConversation(id);
      const conv = res.data?.conversation;
      const loadedMsgs = Array.isArray(res.data?.messages) ? res.data.messages : [];
      setConversationId(conv?.conversation_id || id);
      setConversationTitle(conv?.title || '');
      setMessages(
        loadedMsgs.length > 0
          ? loadedMsgs.map((m) => ({
              id: `msg-${m.message_id}`,
              role: m.role,
              content: m.content,
              actions: Array.isArray(m.actions) ? m.actions : [],
            }))
          : [WELCOME_MESSAGE]
      );
      setDrawerOpen(false);
    } catch {
      // keep current state if fetch fails
    }
  };

  const handleRenameConversation = async (id, title) => {
    await renameAiConversation(id, title);
    setConversations((prev) =>
      prev.map((c) => (Number(c.conversation_id) === Number(id) ? { ...c, title } : c))
    );
    if (Number(conversationId) === Number(id)) {
      setConversationTitle(title);
    }
  };

  const handleDeleteConversation = async (id) => {
    await deleteAiConversation(id);
    setConversations((prev) => prev.filter((c) => Number(c.conversation_id) !== Number(id)));
    if (Number(conversationId) === Number(id)) {
      setConversationId(null);
      setConversationTitle('');
      setMessages([WELCOME_MESSAGE]);
    }
  };

  const handleClearAll = async () => {
    await clearAiConversations();
    setConversations([]);
    setConversationId(null);
    setConversationTitle('');
    setMessages([WELCOME_MESSAGE]);
    setDrawerOpen(false);
  };

  const submitQuestion = async (rawText) => {
    const text = String(rawText || '').trim();
    if (!text || loading) return;

    const userMsg = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: text,
    };

    const historyPayload = messages
      .filter((m) => m.id !== 'welcome' && !m.isError)
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    try {
      const res = await sendAiMessage({
        message: text,
        history: authenticated && conversationId ? undefined : historyPayload,
        conversationId: authenticated ? conversationId : undefined,
        currentPath: location.pathname,
        locale,
      });

      if (res.data?.conversationId) {
        setConversationId(res.data.conversationId);
        if (res.data?.title) setConversationTitle(res.data.title);
      }

      const assistantMsg = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: res.data?.reply || 'Sorry, I could not generate a response.',
        actions: Array.isArray(res.data?.actions) ? res.data.actions : [],
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setSuggestedTicket(res.data?.suggestTicket || null);
      if (Array.isArray(res.data?.suggestions)) {
        setSuggestions(res.data.suggestions);
      }
    } catch (err) {
      const errorText =
        err.response?.data?.message ||
        'Unable to reach Checkchit AI right now. Please try again or visit Support.';
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: errorText,
          isError: true,
          actions: embedded ? [] : [{ label: t('Support'), path: '/support' }],
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitQuestion(input);
    }
  };

  const handleActionClick = (path) => {
    navigate(path);
    if (onClose) onClose();
  };

  const canSubmitTicket = authenticated && ['MEMBER', 'ADMIN'].includes(userRole);
  const lastUserQuestion = [...messages].reverse().find((m) => m.role === 'user')?.content || '';

  const triggerTicketEscalation = () => {
    const relevantTurns = messages
      .filter((m) => m.id !== 'welcome' && !m.isError)
      .slice(-4)
      .map((m) => ({ role: m.role, content: m.content }));
    const payload = {
      category: suggestedTicket?.suggestedCategory || 'General question',
      subject: suggestedTicket?.suggestedSubject || lastUserQuestion.slice(0, 80),
      description: suggestedTicket?.suggestedDescription || lastUserQuestion,
      aiConversationId: conversationId,
      selectedMessages: relevantTurns,
    };

    if (onEscalateToTicket) {
      onEscalateToTicket(payload);
    } else {
      navigate('/support', { state: { option: 'ticket', prefillTicket: payload } });
      if (onClose) onClose();
    }
  };

  return (
    <section
      className={`ai-panel${embedded ? ' ai-panel-embedded' : ''}`}
      aria-label={t('AI Help Assistant')}
    >
      <header
        className={`ai-panel-header${!embedded && onHeaderPointerDown ? ' is-draggable' : ''}${isDragging ? ' is-dragging' : ''}`}
        onPointerDown={(e) => {
          if (!embedded && onHeaderPointerDown && !e.target.closest('button')) {
            onHeaderPointerDown(e);
          }
        }}
        title={!embedded && onHeaderPointerDown ? 'Drag to move window' : undefined}
      >
        <div className="ai-panel-title-wrap">
          <div className="ai-avatar-badge" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 3l1.9 4.5L18.5 9l-4.6 1.5L12 15l-1.9-4.5L5.5 9l4.6-1.5L12 3z" />
              <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />
            </svg>
          </div>
          <div style={{ minWidth: 0 }}>
            <h2 className="ai-panel-title">
              {conversationTitle ? conversationTitle : t('Checkchit AI')}
            </h2>
            <p className="ai-panel-subtitle">
              {providerConfigured ? t('AI-powered website guide') : t('Instant website help guide')}
            </p>
          </div>
        </div>
        <div className="ai-header-actions">
          {authenticated && (
            <button
              type="button"
              className="ai-icon-btn"
              onClick={() => setDrawerOpen((prev) => !prev)}
              title={t('Previous conversations')}
              aria-label={t('Previous conversations')}
              aria-expanded={drawerOpen}
            >
              ☰
            </button>
          )}
          <button
            type="button"
            className="ai-icon-btn"
            onClick={handleNewChat}
            title={t('New chat')}
            aria-label={t('New chat')}
          >
            +
          </button>
          {onClose && (
            <button
              type="button"
              className="ai-icon-btn"
              onClick={onClose}
              title={t('Close')}
              aria-label={t('Close')}
            >
              ✕
            </button>
          )}
        </div>
      </header>

      {drawerOpen && authenticated ? (
        <AiConversationDrawer
          conversations={conversations}
          activeConversationId={conversationId}
          hasMore={drawerHasMore}
          loading={drawerLoading}
          onSelect={handleSelectConversation}
          onNewChat={handleNewChat}
          onRename={handleRenameConversation}
          onDelete={handleDeleteConversation}
          onClearAll={handleClearAll}
          onLoadMore={() => loadConversations({ append: true, cursor: drawerCursor })}
          onClose={() => setDrawerOpen(false)}
        />
      ) : (
        <>
          <div className="ai-messages" role="log" aria-live="polite">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`ai-msg ${
                  msg.role === 'user'
                    ? 'ai-msg-user'
                    : msg.isError
                    ? 'ai-msg-error'
                    : 'ai-msg-assistant'
                }`}
              >
                <div>{msg.content}</div>
                {Array.isArray(msg.actions) && msg.actions.length > 0 && (
                  <div className="ai-action-links">
                    {msg.actions.map((act) => (
                      <button
                        key={act.path}
                        type="button"
                        className="ai-action-pill"
                        onClick={() => handleActionClick(act.path)}
                      >
                        {act.label} →
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}

            {loading && (
              <div className="ai-msg ai-msg-assistant ai-typing">
                {t('Thinking…')}
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {suggestions.length > 0 && messages.length <= 2 && !loading && (
            <div className="ai-suggestions" aria-label={t('Suggested questions')}>
              {suggestions.slice(0, 3).map((q) => (
                <button
                  key={q}
                  type="button"
                  className="ai-suggestion-chip"
                  onClick={() => submitQuestion(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          )}

          {messages.length > 1 && (onEscalateToEmail || canSubmitTicket || suggestedTicket) && (
            <div className="ai-escalate-bar">
              {canSubmitTicket ? (
                <button
                  type="button"
                  className="ai-escalate-btn"
                  onClick={triggerTicketEscalation}
                >
                  {suggestedTicket ? t('Create Support Ticket') : t('Still need help? Create Support Ticket')} →
                </button>
              ) : onEscalateToEmail ? (
                <button
                  type="button"
                  className="ai-escalate-btn"
                  onClick={() => onEscalateToEmail(lastUserQuestion)}
                >
                  {t('Still need help? Switch to Email Support')} →
                </button>
              ) : null}
            </div>
          )}

          <form
            className="ai-composer"
            onSubmit={(e) => {
              e.preventDefault();
              submitQuestion(input);
            }}
          >
            <div className="ai-composer-row">
              <textarea
                ref={inputRef}
                className="ai-composer-input"
                rows={1}
                maxLength={1000}
                placeholder={t('Ask how to use Checkchit…')}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                aria-label={t('Ask how to use Checkchit…')}
              />
              <button
                type="submit"
                className="ai-send-btn"
                disabled={loading || !input.trim()}
              >
                {t('Send')}
              </button>
            </div>
            <p className="ai-privacy-note">
              {t('Never include passwords, OTPs or full bank details.')}
            </p>
          </form>
        </>
      )}
    </section>
  );
}
