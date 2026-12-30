const test = require('node:test');
const assert = require('node:assert/strict');

const convService = require('../services/aiConversationService');
const { createAiController } = require('../controllers/aiController');

function makeMemoryConversationDb() {
  const conversations = [];
  const messages = [];
  const usageLogs = [];
  let nextConvId = 1;
  let nextMsgId = 1;

  return {
    conversations,
    messages,
    usageLogs,
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('INSERT INTO ai_conversations')) {
        const [userId, title] = params;
        const row = {
          conversation_id: nextConvId++,
          user_id: userId,
          title,
          summary: null,
          last_message_at: new Date(),
          created_at: new Date(),
          updated_at: new Date(),
        };
        conversations.push(row);
        return [{ insertId: row.conversation_id }];
      }
      if (s.startsWith('SELECT conversation_id, title, last_message_at')) {
        const userId = params[0];
        const hasCursor = s.includes('AND conversation_id < ?');
        const cursor = hasCursor ? params[1] : null;
        const limit = hasCursor ? params[2] : params[1];
        const filtered = conversations
          .filter((c) => c.user_id === userId && (!hasCursor || c.conversation_id < cursor))
          .sort((a, b) => b.conversation_id - a.conversation_id)
          .slice(0, limit);
        return [filtered];
      }
      if (s.startsWith('SELECT conversation_id, user_id, title, summary')) {
        const [convId, userId] = params;
        return [conversations.filter((c) => c.conversation_id === Number(convId) && c.user_id === userId)];
      }
      if (s.startsWith('SELECT conversation_id, title, summary FROM ai_conversations')) {
        const [convId, userId] = params;
        return [conversations.filter((c) => c.conversation_id === Number(convId) && c.user_id === userId)];
      }
      if (s.startsWith('SELECT summary FROM ai_conversations WHERE conversation_id = ?')) {
        const [convId] = params;
        return [conversations.filter((c) => c.conversation_id === Number(convId))];
      }
      if (s.startsWith('UPDATE ai_conversations SET title = ?')) {
        const [title, convId, userId] = params;
        const row = conversations.find((c) => c.conversation_id === Number(convId) && c.user_id === userId);
        if (!row) return [{ affectedRows: 0 }];
        row.title = title;
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('DELETE FROM ai_conversations WHERE conversation_id = ? AND user_id = ?')) {
        const [convId, userId] = params;
        const idx = conversations.findIndex((c) => c.conversation_id === Number(convId) && c.user_id === userId);
        if (idx === -1) return [{ affectedRows: 0 }];
        conversations.splice(idx, 1);
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].conversation_id === Number(convId)) messages.splice(i, 1);
        }
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('DELETE FROM ai_conversations WHERE user_id = ?')) {
        const [userId] = params;
        const ownedIds = new Set(conversations.filter((c) => c.user_id === userId).map((c) => c.conversation_id));
        for (let i = conversations.length - 1; i >= 0; i--) {
          if (conversations[i].user_id === userId) conversations.splice(i, 1);
        }
        for (let i = messages.length - 1; i >= 0; i--) {
          if (ownedIds.has(messages[i].conversation_id)) messages.splice(i, 1);
        }
        return [{ affectedRows: ownedIds.size }];
      }
      if (s.startsWith('INSERT INTO ai_messages')) {
        const [convId, role, content, actionsOrSource, sourceOrDoc, docId] = params;
        const hasActions = s.includes('NULL, ?, NULL') ? false : true;
        messages.push({
          message_id: nextMsgId++,
          conversation_id: Number(convId),
          role,
          content,
          actions_json: hasActions ? JSON.parse(actionsOrSource) : null,
          source: hasActions ? sourceOrDoc : actionsOrSource,
          doc_id: hasActions ? docId : null,
          created_at: new Date(),
        });
        return [{ insertId: nextMsgId - 1 }];
      }
      if (s.startsWith('SELECT message_id, conversation_id, role, content')) {
        const [convId, limit] = params;
        const list = messages
          .filter((m) => m.conversation_id === Number(convId))
          .sort((a, b) => b.message_id - a.message_id)
          .slice(0, limit);
        return [list];
      }
      if (s.startsWith('SELECT COUNT(*) AS cnt FROM ai_messages')) {
        const [convId] = params;
        return [[{ cnt: messages.filter((m) => m.conversation_id === Number(convId)).length }]];
      }
      if (s.startsWith('SELECT role, content FROM ai_messages')) {
        const [convId, limit] = params;
        return [messages.filter((m) => m.conversation_id === Number(convId)).slice(0, limit)];
      }
      if (s.startsWith('UPDATE ai_conversations SET last_message_at = NOW()')) {
        const hasSummary = s.includes(', summary = ?');
        const convId = hasSummary ? params[1] : params[0];
        const row = conversations.find((c) => c.conversation_id === Number(convId));
        if (row) {
          row.last_message_at = new Date();
          if (hasSummary) row.summary = params[0];
        }
        return [{ affectedRows: row ? 1 : 0 }];
      }
      if (s.startsWith('INSERT INTO ai_usage_logs')) {
        usageLogs.push(params);
        return [{ insertId: usageLogs.length }];
      }
      return [[]];
    },
  };
}

test('aiConversationService supports create, paginated list, rename, delete, clear, and strict cross-user isolation', async () => {
  const db = makeMemoryConversationDb();

  const t1 = await convService.appendTurn(db, {
    userId: 1,
    userMessage: 'My Aadhaar is 2345 6789 0123 and KYC is pending',
    assistantReply: 'Open /profile for DigiLocker KYC.',
    actions: [{ type: 'NAVIGATE', label: 'Profile', path: '/profile' }],
    source: 'built-in',
    docId: 'doc_kyc_verification',
  });
  const t2 = await convService.appendTurn(db, {
    userId: 1,
    userMessage: 'How do auctions work?',
    assistantReply: 'Members place discount bids.',
    source: 'built-in',
  });
  await convService.appendTurn(db, {
    userId: 2,
    userMessage: 'User 2 private question',
    assistantReply: 'User 2 reply',
    source: 'built-in',
  });

  // PII must be redacted in stored messages
  assert.ok(!db.messages.some((m) => m.content.includes('2345 6789 0123')));
  assert.ok(db.messages.some((m) => m.content.includes('[REDACTED_AADHAAR]')));

  // Pagination for User 1
  const page1 = await convService.listConversations(db, 1, { limit: 1 });
  assert.equal(page1.conversations.length, 1);
  assert.equal(page1.hasMore, true);
  const page2 = await convService.listConversations(db, 1, { limit: 1, cursor: page1.nextCursor });
  assert.equal(page2.conversations.length, 1);
  assert.equal(page2.hasMore, false);

  // User 2 cannot read, rename, or delete User 1's conversation
  assert.equal(await convService.getConversation(db, 2, t1.conversationId), null);
  assert.equal(await convService.renameConversation(db, 2, t1.conversationId, 'Hacked'), null);
  assert.equal(await convService.deleteConversation(db, 2, t1.conversationId), false);

  // User 1 can rename and delete own conversation
  const renamed = await convService.renameConversation(db, 1, t1.conversationId, 'KYC Help');
  assert.equal(renamed.title, 'KYC Help');
  assert.equal(await convService.deleteConversation(db, 1, t2.conversationId), true);

  // Clear all only clears User 1's conversations, leaving User 2 intact
  const cleared = await convService.clearAllConversations(db, 1);
  assert.equal(cleared, 1);
  assert.equal((await convService.listConversations(db, 2)).conversations.length, 1);
});

test('aiConversationService generates rolling summary when conversation exceeds 10 messages', async () => {
  const db = makeMemoryConversationDb();
  let convId = null;

  for (let i = 1; i <= 6; i++) {
    const res = await convService.appendTurn(db, {
      userId: 5,
      conversationId: convId,
      userMessage: `Question number ${i} about installments`,
      assistantReply: `Answer number ${i}`,
      source: 'built-in',
    });
    convId = res.conversationId;
  }

  const loaded = await convService.loadPromptHistory(db, 5, convId);
  assert.ok(loaded.conversation.summary);
  assert.match(loaded.conversation.summary, /Question number 1/);
  assert.equal(loaded.history[0].role, 'assistant');
  assert.match(loaded.history[0].content, /^Earlier conversation summary:/);
});

test('aiController enforces ownership when continuing a conversationId', async () => {
  const db = makeMemoryConversationDb();
  const c1 = await convService.appendTurn(db, {
    userId: 10,
    userMessage: 'Hello',
    assistantReply: 'Hi',
    source: 'built-in',
  });

  const controller = createAiController({
    dbPromise: db,
    rateLimiter: async () => 1,
    conversationService: convService,
    generateReply: async () => ({
      reply: 'Reply',
      actions: [],
      suggestions: [],
      source: 'built-in',
      blocked: false,
      sanitizedMessage: 'Test',
      usage: { promptTokens: 0, completionTokens: 0 },
    }),
  });

  // User 20 tries to post into User 10's conversationId -> 404
  const res = {
    statusCode: 200,
    body: null,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
  await controller.chat(
    {
      ip: '127.0.0.1',
      user: { id: 20, role: 'MEMBER' },
      body: { message: 'Inject', conversationId: c1.conversationId },
    },
    res,
    (e) => {
      throw e;
    }
  );
  assert.equal(res.statusCode, 404);
});
