const { consumeLimit, hash } = require('../services/communicationPolicy');
const {
  generateAssistantReply,
  getSuggestionsForContext,
} = require('../services/aiAssistantService');
const defaultConversationService = require('../services/aiConversationService');

const AI_RATE_LIMIT = Number(process.env.AI_RATE_LIMIT_MAX || 30);
const AI_RATE_WINDOW_SEC = Number(process.env.AI_RATE_LIMIT_WINDOW_SEC || 60);

function createAiController({
  dbPromise = null,
  rateLimiter = consumeLimit,
  generateReply = generateAssistantReply,
  getSuggestionsFn = getSuggestionsForContext,
  conversationService = defaultConversationService,
} = {}) {
  const getDb = () => dbPromise || require('../db').promise();
  const getSuggestions = (req, res) => {
    const role = req.user?.role || null;
    const currentPath = typeof req.query.path === 'string' ? req.query.path : '/';
    const suggestions = getSuggestionsFn({ currentPath, role });
    return res.json({
      suggestions,
      providerConfigured: Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY),
    });
  };

  const chat = async (req, res, next) => {
    const startedAt = Date.now();
    try {
      const activeDb = getDb();
      const role = req.user?.role || null;
      const userId = req.user?.id || null;
      const rateKey = userId
        ? `ai:user:${userId}`
        : `ai:ip:${hash(req.ip || 'unknown').slice(0, 48)}`;

      await rateLimiter(activeDb, rateKey, AI_RATE_LIMIT, AI_RATE_WINDOW_SEC);

      const { message, history, conversationId, currentPath, locale, saveHistory } = req.body || {};
      if (typeof message !== 'string' || !message.trim()) {
        return res.status(400).json({ message: 'Please enter a question for the AI assistant.' });
      }

      let effectiveHistory = history;
      let targetConversationId = conversationId ? Number(conversationId) : null;
      if (conversationId && !Number.isInteger(targetConversationId)) {
        return res.status(400).json({ message: 'Invalid conversationId.' });
      }

      if (userId && targetConversationId) {
        const loaded = await conversationService.loadPromptHistory(activeDb, userId, targetConversationId);
        if (!loaded) {
          return res.status(404).json({ message: 'Conversation not found.' });
        }
        effectiveHistory = loaded.history;
      }

      const result = await generateReply({
        message,
        history: effectiveHistory,
        currentPath: typeof currentPath === 'string' ? currentPath : '/',
        userId,
        role,
        locale: typeof locale === 'string' ? locale : 'en',
      });

      let savedConv = null;
      if (userId && !result.blocked && saveHistory !== false) {
        savedConv = await conversationService.appendTurn(activeDb, {
          userId,
          conversationId: targetConversationId,
          userMessage: result.sanitizedMessage || message,
          assistantReply: result.reply,
          actions: result.actions,
          source: result.source,
          docId: result.docId,
        });
      }

      await conversationService.logUsage(activeDb, {
        userId,
        provider: result.source || 'built-in',
        promptTokens: result.usage?.promptTokens || 0,
        completionTokens: result.usage?.completionTokens || 0,
        latencyMs: Date.now() - startedAt,
        success: true,
      });

      const { usage: _u, sanitizedMessage: _s, blocked: _b, ...publicResult } = result;
      return res.json({
        ...publicResult,
        conversationId: savedConv?.conversationId ?? targetConversationId ?? null,
        title: savedConv?.title ?? null,
      });
    } catch (err) {
      if (err.status === 429) {
        return res.status(429).json({
          message: 'Too many AI help requests. Please wait a moment and try again.',
        });
      }
      if (err.status === 400 || err.status === 404) {
        return res.status(err.status).json({ message: err.message });
      }
      return next(err);
    }
  };

  const listConversations = async (req, res, next) => {
    try {
      const data = await conversationService.listConversations(getDb(), req.user.id, {
        limit: req.query.limit,
        cursor: req.query.cursor,
      });
      return res.json(data);
    } catch (err) {
      return next(err);
    }
  };

  const getConversation = async (req, res, next) => {
    try {
      const convId = Number(req.params.id);
      if (!Number.isInteger(convId)) return res.status(400).json({ message: 'Invalid conversation ID.' });
      const data = await conversationService.getConversation(getDb(), req.user.id, convId, {
        limit: req.query.limit,
        beforeId: req.query.beforeId,
      });
      if (!data) return res.status(404).json({ message: 'Conversation not found.' });
      return res.json(data);
    } catch (err) {
      return next(err);
    }
  };

  const renameConversation = async (req, res, next) => {
    try {
      const convId = Number(req.params.id);
      if (!Number.isInteger(convId)) return res.status(400).json({ message: 'Invalid conversation ID.' });
      const updated = await conversationService.renameConversation(
        getDb(),
        req.user.id,
        convId,
        req.body?.title
      );
      if (!updated) return res.status(404).json({ message: 'Conversation not found.' });
      return res.json(updated);
    } catch (err) {
      if (err.status === 400) return res.status(400).json({ message: err.message });
      return next(err);
    }
  };

  const deleteConversation = async (req, res, next) => {
    try {
      const convId = Number(req.params.id);
      if (!Number.isInteger(convId)) return res.status(400).json({ message: 'Invalid conversation ID.' });
      const deleted = await conversationService.deleteConversation(getDb(), req.user.id, convId);
      if (!deleted) return res.status(404).json({ message: 'Conversation not found.' });
      return res.json({ deleted: true, conversation_id: convId });
    } catch (err) {
      return next(err);
    }
  };

  const clearAllConversations = async (req, res, next) => {
    try {
      const deletedCount = await conversationService.clearAllConversations(getDb(), req.user.id);
      return res.json({ cleared: true, deletedCount });
    } catch (err) {
      return next(err);
    }
  };

  return {
    getSuggestions,
    chat,
    listConversations,
    getConversation,
    renameConversation,
    deleteConversation,
    clearAllConversations,
  };
}

const defaultController = createAiController();

module.exports = {
  ...defaultController,
  createAiController,
  AI_RATE_LIMIT,
  AI_RATE_WINDOW_SEC,
};
