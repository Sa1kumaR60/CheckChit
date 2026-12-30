const { redactSensitiveText } = require('./ai/piiGuard');

const MAX_TITLE_LENGTH = 120;
const RECENT_TURNS_FOR_PROMPT = 6;
const SUMMARIZE_THRESHOLD_MESSAGES = 10;

function deriveTitleFromMessage(message) {
  const { sanitized } = redactSensitiveText(String(message || '').trim());
  const singleLine = sanitized.replace(/\s+/g, ' ').trim();
  if (!singleLine) return 'New Conversation';
  return singleLine.length > 60 ? `${singleLine.slice(0, 57)}...` : singleLine;
}

function buildRollingSummary(existingSummary, olderMessages) {
  const snippets = olderMessages
    .filter((m) => m.role === 'user')
    .map((m) => redactSensitiveText(m.content).sanitized.replace(/\s+/g, ' ').trim().slice(0, 90))
    .filter(Boolean);

  const joined = [existingSummary, ...snippets].filter(Boolean).join(' | ');
  return joined.length > 700 ? joined.slice(-700) : joined;
}

function estimateCostUsd(provider, promptTokens = 0, completionTokens = 0) {
  if (provider === 'built-in') return 0;
  // Conservative blended reference estimate per 1M tokens
  const rateIn = provider === 'gemini' ? 0.15 : 0.15;
  const rateOut = provider === 'gemini' ? 0.60 : 0.60;
  return Number(((promptTokens * rateIn + completionTokens * rateOut) / 1_000_000).toFixed(6));
}

async function createConversation(dbPromise, userId, rawTitle = 'New Conversation') {
  const title = deriveTitleFromMessage(rawTitle) || 'New Conversation';
  const [result] = await dbPromise.query(
    'INSERT INTO ai_conversations (user_id, title) VALUES (?, ?)',
    [userId, title]
  );
  return {
    conversation_id: result.insertId,
    user_id: userId,
    title,
    summary: null,
  };
}

async function listConversations(dbPromise, userId, { limit = 20, cursor = null } = {}) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
  const params = [userId];
  let cursorSql = '';
  if (cursor && Number.isInteger(Number(cursor))) {
    cursorSql = 'AND conversation_id < ?';
    params.push(Number(cursor));
  }
  params.push(safeLimit + 1);

  const [rows] = await dbPromise.query(
    `SELECT conversation_id, title, last_message_at, created_at, updated_at
     FROM ai_conversations
     WHERE user_id = ? ${cursorSql}
     ORDER BY last_message_at DESC, conversation_id DESC
     LIMIT ?`,
    params
  );

  const hasMore = rows.length > safeLimit;
  const conversations = hasMore ? rows.slice(0, safeLimit) : rows;
  const nextCursor = hasMore ? conversations[conversations.length - 1].conversation_id : null;
  return { conversations, nextCursor, hasMore };
}

async function getConversation(dbPromise, userId, conversationId, { limit = 50, beforeId = null } = {}) {
  const [[conversation]] = await dbPromise.query(
    'SELECT conversation_id, user_id, title, summary, last_message_at, created_at, updated_at FROM ai_conversations WHERE conversation_id = ? AND user_id = ?',
    [conversationId, userId]
  );
  if (!conversation) return null;

  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const params = [conversationId];
  let beforeSql = '';
  if (beforeId && Number.isInteger(Number(beforeId))) {
    beforeSql = 'AND message_id < ?';
    params.push(Number(beforeId));
  }
  params.push(safeLimit);

  const [rows] = await dbPromise.query(
    `SELECT message_id, conversation_id, role, content, actions_json, source, doc_id, created_at
     FROM ai_messages
     WHERE conversation_id = ? ${beforeSql}
     ORDER BY message_id DESC
     LIMIT ?`,
    params
  );

  const messages = rows.reverse().map((row) => ({
    ...row,
    actions: typeof row.actions_json === 'string' ? JSON.parse(row.actions_json) : row.actions_json || [],
  }));

  return { conversation, messages };
}

async function renameConversation(dbPromise, userId, conversationId, rawTitle) {
  const cleanTitle = redactSensitiveText(String(rawTitle || '').trim())
    .sanitized.replace(/\s+/g, ' ')
    .slice(0, MAX_TITLE_LENGTH);
  if (!cleanTitle) {
    throw Object.assign(new Error('Conversation title is required.'), { status: 400 });
  }

  const [res] = await dbPromise.query(
    'UPDATE ai_conversations SET title = ? WHERE conversation_id = ? AND user_id = ?',
    [cleanTitle, conversationId, userId]
  );
  if (!res.affectedRows) return null;

  return { conversation_id: Number(conversationId), title: cleanTitle };
}

async function deleteConversation(dbPromise, userId, conversationId) {
  const [res] = await dbPromise.query(
    'DELETE FROM ai_conversations WHERE conversation_id = ? AND user_id = ?',
    [conversationId, userId]
  );
  return res.affectedRows > 0;
}

async function clearAllConversations(dbPromise, userId) {
  const [res] = await dbPromise.query('DELETE FROM ai_conversations WHERE user_id = ?', [userId]);
  return res.affectedRows;
}

async function loadPromptHistory(dbPromise, userId, conversationId) {
  const data = await getConversation(dbPromise, userId, conversationId, { limit: RECENT_TURNS_FOR_PROMPT });
  if (!data) return null;

  const history = [];
  if (data.conversation.summary) {
    history.push({
      role: 'assistant',
      content: `Earlier conversation summary: ${data.conversation.summary}`,
    });
  }
  for (const m of data.messages) {
    history.push({ role: m.role, content: m.content });
  }
  return { conversation: data.conversation, history };
}

async function appendTurn(
  dbPromise,
  {
    userId,
    conversationId = null,
    userMessage,
    assistantReply,
    actions = [],
    source = 'built-in',
    docId = null,
  }
) {
  const safeUser = redactSensitiveText(String(userMessage || '')).sanitized;
  const safeAssistant = redactSensitiveText(String(assistantReply || '')).sanitized;
  const safeSource = ['gemini', 'openai', 'built-in'].includes(source) ? source : 'built-in';

  const connection = typeof dbPromise.getConnection === 'function' ? await dbPromise.getConnection() : dbPromise;
  const hasTx = typeof connection.beginTransaction === 'function';

  try {
    if (hasTx) await connection.beginTransaction();

    let convId = conversationId ? Number(conversationId) : null;
    let title = null;

    if (convId) {
      const [[existing]] = await connection.query(
        'SELECT conversation_id, title, summary FROM ai_conversations WHERE conversation_id = ? AND user_id = ? FOR UPDATE',
        [convId, userId]
      );
      if (!existing) {
        if (hasTx) await connection.rollback();
        throw Object.assign(new Error('Conversation not found.'), { status: 404 });
      }
      title = existing.title;
    } else {
      title = deriveTitleFromMessage(safeUser);
      const [created] = await connection.query(
        'INSERT INTO ai_conversations (user_id, title) VALUES (?, ?)',
        [userId, title]
      );
      convId = created.insertId;
    }

    await connection.query(
      'INSERT INTO ai_messages (conversation_id, role, content, actions_json, source, doc_id) VALUES (?, ?, ?, NULL, ?, NULL)',
      [convId, 'user', safeUser, safeSource]
    );
    await connection.query(
      'INSERT INTO ai_messages (conversation_id, role, content, actions_json, source, doc_id) VALUES (?, ?, ?, ?, ?, ?)',
      [convId, 'assistant', safeAssistant, JSON.stringify(actions || []), safeSource, docId || null]
    );

    const [[countRow]] = await connection.query(
      'SELECT COUNT(*) AS cnt FROM ai_messages WHERE conversation_id = ?',
      [convId]
    );

    let updatedSummarySql = '';
    const updateParams = [];
    if (Number(countRow?.cnt || 0) > SUMMARIZE_THRESHOLD_MESSAGES) {
      const [older] = await connection.query(
        `SELECT role, content FROM ai_messages WHERE conversation_id = ? ORDER BY message_id ASC LIMIT ?`,
        [convId, Number(countRow.cnt) - RECENT_TURNS_FOR_PROMPT]
      );
      const [[convRow]] = await connection.query(
        'SELECT summary FROM ai_conversations WHERE conversation_id = ?',
        [convId]
      );
      const newSummary = buildRollingSummary(convRow?.summary || '', older);
      updatedSummarySql = ', summary = ?';
      updateParams.push(newSummary);
    }

    updateParams.push(convId);
    await connection.query(
      `UPDATE ai_conversations SET last_message_at = NOW()${updatedSummarySql} WHERE conversation_id = ?`,
      updateParams
    );

    if (hasTx) await connection.commit();
    return { conversationId: convId, title };
  } catch (err) {
    if (hasTx) {
      try {
        await connection.rollback();
      } catch {
        // ignore rollback error
      }
    }
    throw err;
  } finally {
    if (hasTx && typeof connection.release === 'function') {
      connection.release();
    }
  }
}

async function logUsage(
  dbPromise,
  { userId = null, provider = 'built-in', promptTokens = 0, completionTokens = 0, latencyMs = 0, success = true }
) {
  try {
    const cost = estimateCostUsd(provider, promptTokens, completionTokens);
    await dbPromise.query(
      `INSERT INTO ai_usage_logs (user_id, provider, prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms, success)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [userId, provider, promptTokens, completionTokens, cost, Math.round(latencyMs), success ? 1 : 0]
    );
  } catch (err) {
    console.warn('AI usage log skipped:', err.message);
  }
}

module.exports = {
  createConversation,
  listConversations,
  getConversation,
  renameConversation,
  deleteConversation,
  clearAllConversations,
  loadPromptHistory,
  appendTurn,
  logUsage,
  deriveTitleFromMessage,
};
