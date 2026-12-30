const { KNOWLEDGE_DOCS, SYNONYM_MAP, ESCALATION_PHRASES } = require('./knowledgeDocs');
const { sanitizeActions } = require('./actionValidator');

const CONFIDENCE_HIGH = 0.65;
const CONFIDENCE_MEDIUM = 0.35;

function tokenizeAndNormalize(text) {
  const rawTokens = String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

  const normalized = [];
  for (const tok of rawTokens) {
    normalized.push(tok);
    if (SYNONYM_MAP[tok]) {
      normalized.push(SYNONYM_MAP[tok]);
    }
  }
  return [...new Set(normalized)];
}

// Compute IDF across KNOWLEDGE_DOCS so rare domain terms (kyc, auction, digilocker) weigh more than generic words
const DOC_COUNT = KNOWLEDGE_DOCS.length;
const TERM_DF = new Map();
for (const doc of KNOWLEDGE_DOCS) {
  for (const kw of new Set(doc.keywords)) {
    TERM_DF.set(kw, (TERM_DF.get(kw) || 0) + 1);
  }
}

function idf(term) {
  const df = TERM_DF.get(term) || 0;
  return Math.log(1 + (DOC_COUNT - df + 0.5) / (df + 0.5));
}

function scoreDoc(doc, tokens, lowerText, currentPath) {
  let tokenScore = 0;
  let maxPossible = 0;
  let matchedKeywords = 0;

  for (const kw of doc.keywords) {
    const w = idf(kw);
    maxPossible += w;
    if (tokens.includes(kw)) {
      tokenScore += w;
      matchedKeywords += 1;
    }
  }

  const canonicalText = tokens.join(' ');
  let phraseBoost = 0;
  for (const phrase of doc.phrases || []) {
    if (lowerText.includes(phrase) || canonicalText.includes(phrase)) {
      phraseBoost += 0.25;
    }
  }

  const routeBoost =
    currentPath && doc.routes.some((r) => r !== '/' && currentPath.startsWith(r)) ? 0.12 : 0;

  // Normalize token overlap relative to a realistic query matching 2-3 weighted keywords
  const denominator = Math.max(1, Math.min(maxPossible, 3.8));
  const rawConfidence = tokenScore / denominator + phraseBoost + routeBoost;
  const confidence = Math.min(1, Number(rawConfidence.toFixed(3)));

  return { doc, confidence, matchedKeywords };
}

function detectEscalationRequest(lowerText) {
  return ESCALATION_PHRASES.some((phrase) => lowerText.includes(phrase));
}

function localizedText(doc, locale) {
  const lang = ['en', 'te', 'hi'].includes(locale) ? locale : 'en';
  return doc.answers[lang] || doc.answers.en;
}

function isSimpleGreeting(lowerText) {
  return /^(hi|hello|hey|namaste|namaskaram|good morning|good evening|help)\b/i.test(lowerText) && lowerText.length < 25;
}

function analyzeQuery({ message, currentPath = '/', locale = 'en' }) {
  const text = String(message || '').trim();
  const lowerText = text.toLowerCase();
  const tokens = tokenizeAndNormalize(text);
  const explicitEscalation = detectEscalationRequest(lowerText);

  if (isSimpleGreeting(lowerText)) {
    return {
      intent: 'greeting',
      docId: null,
      confidence: 1,
      confidenceBand: 'HIGH',
      suggestTicket: false,
      reply:
        'Hello! I am Checkchit AI. I can help you with login, KYC verification, joining or inviting to chits, monthly installments, and live auctions.\n\nWhat would you like help with today?',
      actions: [],
      candidates: [],
    };
  }

  const ranked = KNOWLEDGE_DOCS.map((doc) => scoreDoc(doc, tokens, lowerText, currentPath)).sort(
    (a, b) => b.confidence - a.confidence
  );

  const top = ranked[0];
  const second = ranked[1];

  if (explicitEscalation) {
    return {
      intent: top?.confidence >= CONFIDENCE_MEDIUM ? top.doc.intent : 'escalation',
      docId: top?.confidence >= CONFIDENCE_MEDIUM ? top.doc.docId : null,
      confidence: top?.confidence || 0,
      confidenceBand: 'LOW',
      suggestTicket: {
        reason: 'User requested human support or reported an unresolved issue.',
        suggestedCategory: 'General question',
        suggestedSubject: text.slice(0, 80),
        suggestedDescription: text,
      },
      reply:
        'If Checkchit AI has not resolved your issue, our human support team can review it directly. You can use the "Create Support Ticket" option below (or visit /support) and include any relevant transaction or group reference.',
      actions: sanitizeActions([{ label: 'Open Support', path: '/support' }]),
      candidates: ranked.slice(0, 3).map((r) => ({ docId: r.doc.docId, intent: r.doc.intent, confidence: r.confidence })),
    };
  }

  if (top && top.confidence >= CONFIDENCE_HIGH) {
    return {
      intent: top.doc.intent,
      docId: top.doc.docId,
      confidence: top.confidence,
      confidenceBand: 'HIGH',
      suggestTicket: null,
      reply: localizedText(top.doc, locale),
      actions: sanitizeActions(top.doc.actions),
      candidates: ranked.slice(0, 3).map((r) => ({ docId: r.doc.docId, intent: r.doc.intent, confidence: r.confidence })),
    };
  }

  if (top && top.confidence >= CONFIDENCE_MEDIUM) {
    const gap = top.confidence - (second?.confidence || 0);
    const hasClearWinner = top.confidence >= 0.48 && (gap >= 0.14 || !second || second.confidence < 0.25);

    if (hasClearWinner) {
      return {
        intent: top.doc.intent,
        docId: top.doc.docId,
        confidence: top.confidence,
        confidenceBand: 'MEDIUM',
        suggestTicket: null,
        reply: localizedText(top.doc, locale),
        actions: sanitizeActions(top.doc.actions),
        candidates: ranked.slice(0, 3).map((r) => ({ docId: r.doc.docId, intent: r.doc.intent, confidence: r.confidence })),
      };
    }

    const topOptions = [top, second].filter((c) => c && c.confidence >= 0.22);
    const optionLabels = topOptions.map((c) => c.doc.intent.replace(/_/g, ' ')).join(', or ');
    return {
      intent: top.doc.intent,
      docId: null,
      confidence: top.confidence,
      confidenceBand: 'MEDIUM',
      suggestTicket: null,
      reply: `Could you clarify what you need help with? It sounds like you may be asking about ${optionLabels || 'one of your account features'}. Please rephrase with a bit more detail so I can give you the exact steps.`,
      actions: sanitizeActions(topOptions.flatMap((c) => c.doc.actions || [])),
      candidates: ranked.slice(0, 3).map((r) => ({ docId: r.doc.docId, intent: r.doc.intent, confidence: r.confidence })),
    };
  }

  return {
    intent: 'unknown',
    docId: null,
    confidence: top?.confidence || 0,
    confidenceBand: 'LOW',
    suggestTicket: {
      reason: 'Low confidence match in Checkchit Knowledge Base.',
      suggestedCategory: 'General question',
      suggestedSubject: text.slice(0, 80),
      suggestedDescription: text,
    },
    reply:
      'I am not fully sure which Checkchit feature you need help with, and I do not want to guess. I can help with:\n' +
      '• Login & Account Security (/security)\n' +
      '• DigiLocker KYC verification (/profile)\n' +
      '• Joining chits & invitations (/member)\n' +
      '• Monthly installments & payment status (/payments)\n' +
      '• Live auctions & bidding (/auctions)\n\n' +
      'You can rephrase your question or create a Support Ticket on /support for human assistance.',
    actions: sanitizeActions([{ label: 'Open Support', path: '/support' }]),
    candidates: [],
  };
}

module.exports = {
  analyzeQuery,
  tokenizeAndNormalize,
  CONFIDENCE_HIGH,
  CONFIDENCE_MEDIUM,
};
