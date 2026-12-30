import { useState } from 'react';
import { useLanguage } from '../languageContext';

export default function AiConversationDrawer({
  conversations,
  activeConversationId,
  hasMore,
  loading,
  onSelect,
  onNewChat,
  onRename,
  onDelete,
  onClearAll,
  onLoadMore,
  onClose,
}) {
  const { t } = useLanguage();
  const [editingId, setEditingId] = useState(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const startRename = (conv) => {
    setEditingId(conv.conversation_id);
    setDraftTitle(conv.title || '');
  };

  const submitRename = async (conversationId) => {
    const trimmed = draftTitle.trim();
    if (!trimmed) return;
    await onRename(conversationId, trimmed);
    setEditingId(null);
  };

  return (
    <div className="ai-drawer" role="region" aria-label={t('Previous conversations')}>
      <div className="ai-drawer-header">
        <strong>{t('Previous conversations')}</strong>
        <div className="ai-header-actions">
          <button type="button" className="ai-action-pill" onClick={onNewChat}>
            + {t('New chat')}
          </button>
          <button
            type="button"
            className="ai-icon-btn"
            onClick={onClose}
            aria-label={t('Close')}
            title={t('Close')}
          >
            ✕
          </button>
        </div>
      </div>

      <div className="ai-drawer-list">
        {loading && conversations.length === 0 ? (
          <p className="ai-drawer-empty">{t('Loading conversations…')}</p>
        ) : conversations.length === 0 ? (
          <p className="ai-drawer-empty">{t('No saved conversations yet.')}</p>
        ) : (
          conversations.map((conv) => {
            const isActive = Number(conv.conversation_id) === Number(activeConversationId);
            const isEditing = editingId === conv.conversation_id;
            return (
              <div
                key={conv.conversation_id}
                className={`ai-drawer-item${isActive ? ' is-active' : ''}`}
              >
                {isEditing ? (
                  <div className="ai-drawer-rename">
                    <input
                      type="text"
                      className="ai-composer-input"
                      value={draftTitle}
                      maxLength={120}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void submitRename(conv.conversation_id);
                        } else if (e.key === 'Escape') {
                          setEditingId(null);
                        }
                      }}
                      aria-label={t('Rename conversation')}
                    />
                    <button
                      type="button"
                      className="ai-action-pill"
                      onClick={() => submitRename(conv.conversation_id)}
                    >
                      {t('Save')}
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="ai-drawer-item-btn"
                      onClick={() => onSelect(conv.conversation_id)}
                    >
                      <span className="ai-drawer-title">{conv.title}</span>
                    </button>
                    <div className="ai-drawer-item-actions">
                      <button
                        type="button"
                        className="ai-icon-btn"
                        title={t('Rename')}
                        aria-label={t('Rename')}
                        onClick={() => startRename(conv)}
                      >
                        ✎
                      </button>
                      <button
                        type="button"
                        className="ai-icon-btn"
                        title={t('Delete')}
                        aria-label={t('Delete')}
                        onClick={() => onDelete(conv.conversation_id)}
                      >
                        🗑
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}

        {hasMore && (
          <button type="button" className="ai-action-pill" onClick={onLoadMore} disabled={loading}>
            {t('Load more')}
          </button>
        )}
      </div>

      {conversations.length > 0 && (
        <div className="ai-drawer-footer">
          {!confirmClear ? (
            <button
              type="button"
              className="ai-clear-all-btn"
              onClick={() => setConfirmClear(true)}
            >
              {t('Clear history')}
            </button>
          ) : (
            <div className="ai-clear-confirm">
              <p>
                {t(
                  'Deleting AI history permanently removes your chat messages. Any support tickets you already submitted will retain their attached issue summary.'
                )}
              </p>
              <div className="ai-header-actions">
                <button
                  type="button"
                  className="ai-send-btn"
                  onClick={async () => {
                    await onClearAll();
                    setConfirmClear(false);
                  }}
                >
                  {t('Confirm')}
                </button>
                <button
                  type="button"
                  className="ai-action-pill"
                  onClick={() => setConfirmClear(false)}
                >
                  {t('Cancel')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
