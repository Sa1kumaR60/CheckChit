const geminiProvider = require('./providers/geminiProvider');
const openaiProvider = require('./providers/openaiProvider');
const { sanitizeActions } = require('./actionValidator');

const DEFAULT_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 12000);
const DEFAULT_MAX_TOKENS = Number(process.env.AI_MAX_TOKENS || 500);
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 60 * 1000;

function parseProviderOrder(orderStr) {
  const raw = String(orderStr || process.env.AI_PROVIDER_ORDER || 'gemini,openai,local');
  const list = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => ['gemini', 'openai', 'local'].includes(s));
  if (!list.includes('local')) list.push('local');
  return [...new Set(list)];
}

function createOrchestrator({
  providers = { gemini: geminiProvider, openai: openaiProvider },
  nowFn = () => Date.now(),
  dailyTokenLimit = Number(process.env.AI_DAILY_TOKEN_LIMIT || 500000),
} = {}) {
  const circuitState = new Map();
  let usageDayKey = '';
  let dailyTokensUsed = 0;

  function todayKey() {
    return new Date(nowFn()).toISOString().slice(0, 10);
  }

  function getTokensToday() {
    const k = todayKey();
    if (k !== usageDayKey) {
      usageDayKey = k;
      dailyTokensUsed = 0;
    }
    return dailyTokensUsed;
  }

  function recordTokens(usage) {
    getTokensToday();
    const total = Number(usage?.promptTokens || 0) + Number(usage?.completionTokens || 0);
    dailyTokensUsed += total;
  }

  function getCircuit(name) {
    if (!circuitState.has(name)) {
      circuitState.set(name, { failures: 0, openUntil: 0 });
    }
    return circuitState.get(name);
  }

  function isCircuitOpen(name) {
    const state = getCircuit(name);
    if (state.openUntil > nowFn()) {
      return true;
    }
    return false;
  }

  function recordFailure(name) {
    const state = getCircuit(name);
    state.failures += 1;
    if (state.failures >= CIRCUIT_FAILURE_THRESHOLD) {
      state.openUntil = nowFn() + CIRCUIT_COOLDOWN_MS;
    }
  }

  function recordSuccess(name) {
    circuitState.set(name, { failures: 0, openUntil: 0 });
  }

  async function generate({ systemPrompt, messages, localResult, providerOrder }) {
    const order = Array.isArray(providerOrder) ? providerOrder : parseProviderOrder();
    const overBudget = getTokensToday() >= dailyTokenLimit;

    if (!overBudget) {
      for (const name of order) {
        if (name === 'local') break;
        const provider = providers[name];
        if (!provider || (typeof provider.isConfigured === 'function' && !provider.isConfigured())) {
          continue;
        }
        if (isCircuitOpen(name)) {
          continue;
        }

        try {
          const result = await provider.generate({
            systemPrompt,
            messages,
            timeoutMs: DEFAULT_TIMEOUT_MS,
            maxTokens: DEFAULT_MAX_TOKENS,
          });
          recordSuccess(name);
          recordTokens(result.usage);
          return {
            reply: result.text,
            source: name,
            actions: sanitizeActions(localResult.actions),
            docId: localResult.docId,
            confidenceBand: localResult.confidenceBand,
            suggestTicket: localResult.suggestTicket || null,
            usage: result.usage,
          };
        } catch (err) {
          recordFailure(name);
          console.warn(`AI provider ${name} failed:`, err.message);
        }
      }
    }

    return {
      reply: localResult.reply,
      source: 'built-in',
      actions: sanitizeActions(localResult.actions),
      docId: localResult.docId,
      confidenceBand: localResult.confidenceBand,
      suggestTicket: localResult.suggestTicket || null,
      usage: { promptTokens: 0, completionTokens: 0 },
    };
  }

  return {
    generate,
    getCircuitState: (name) => ({ ...getCircuit(name) }),
    getDailyTokensUsed: () => getTokensToday(),
  };
}

const defaultOrchestrator = createOrchestrator();

module.exports = {
  createOrchestrator,
  defaultOrchestrator,
  parseProviderOrder,
  CIRCUIT_FAILURE_THRESHOLD,
  CIRCUIT_COOLDOWN_MS,
};
