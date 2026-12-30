const test = require('node:test');
const assert = require('node:assert/strict');

const { analyzeQuery } = require('../services/ai/intentEngine');
const { createOrchestrator } = require('../services/ai/aiOrchestrator');
const { generateAssistantReply } = require('../services/aiAssistantService');

test('intentEngine detects English, Telugu, Hindi, Tenglish, and Hinglish queries accurately', () => {
  const tenglishKyc = analyzeQuery({ message: 'Naa KYC inka pending lo undi', locale: 'te' });
  assert.equal(tenglishKyc.intent, 'kyc');
  assert.equal(tenglishKyc.docId, 'doc_kyc_verification');
  assert.equal(tenglishKyc.confidenceBand, 'HIGH');
  assert.match(tenglishKyc.reply, /KYC/);

  const hinglishPay = analyzeQuery({ message: 'Mera payment pending kyu dikha raha hai?', locale: 'hi' });
  assert.equal(hinglishPay.intent, 'payments');
  assert.equal(hinglishPay.docId, 'doc_payments_installments');
  assert.ok(['HIGH', 'MEDIUM'].includes(hinglishPay.confidenceBand));

  const tenglishFine = analyzeQuery({ message: 'Installment late fee entha?', currentPath: '/payments', locale: 'en' });
  assert.equal(tenglishFine.intent, 'payments');
  assert.equal(tenglishFine.confidenceBand, 'HIGH');
  assert.match(tenglishFine.reply, /Payments/);

  const teluguAuction = analyzeQuery({ message: 'వేలం ఎలా పని చేస్తుంది?', locale: 'te' });
  assert.equal(teluguAuction.intent, 'auctions');
  assert.match(teluguAuction.reply, /Auctions/);

  const hindiWallet = analyzeQuery({ message: 'मेरा वॉलेट बैलेंस कैसे देखें?', locale: 'hi' });
  assert.notEqual(hindiWallet.intent, 'wallet');

  const speechTypoGroup = analyzeQuery({ message: 'How many cheats currently I am running', currentPath: '/admin', locale: 'en' });
  assert.equal(speechTypoGroup.intent, 'group_status');
  assert.equal(speechTypoGroup.confidenceBand, 'HIGH');

  const deleteChit = analyzeQuery({ message: 'how to delete the chit group', currentPath: '/admin', locale: 'en' });
  assert.equal(deleteChit.intent, 'delete_chit');
  assert.equal(deleteChit.confidenceBand, 'HIGH');
  assert.match(deleteChit.reply, /Delete Chit/);

  const deleteAccount = analyzeQuery({ message: 'how to delete this account', currentPath: '/profile', locale: 'en' });
  assert.equal(deleteAccount.intent, 'delete_account');
  assert.equal(deleteAccount.confidenceBand, 'HIGH');
  assert.match(deleteAccount.reply, /Deactivate My Account/);

  const editPic = analyzeQuery({ message: 'how to edit profile picture', currentPath: '/admin', locale: 'en' });
  assert.equal(editPic.intent, 'profile_photo');
  assert.equal(editPic.confidenceBand, 'HIGH');
  assert.match(editPic.reply, /Adjust your profile photo/);
  assert.doesNotMatch(editPic.reply, /Deactivate/);
});

test('intentEngine handles low-confidence unknown queries and explicit escalation with suggestTicket', () => {
  const unknown = analyzeQuery({ message: 'asdfghjkl qwerty zxcvbnm', locale: 'en' });
  assert.equal(unknown.confidenceBand, 'LOW');
  assert.equal(unknown.docId, null);
  assert.ok(unknown.suggestTicket);
  assert.match(unknown.reply, /do not want to guess/i);

  const escalate = analyzeQuery({ message: 'This is still not working, please create support ticket', locale: 'en' });
  assert.ok(escalate.suggestTicket);
  assert.ok(escalate.actions.some((a) => a.path === '/support'));
});

test('aiOrchestrator falls back Gemini -> OpenAI -> Local KB and opens circuit breaker after 3 failures', async () => {
  let now = 1000;
  let geminiCalls = 0;
  let openaiCalls = 0;

  const orchestrator = createOrchestrator({
    nowFn: () => now,
    providers: {
      gemini: {
        isConfigured: () => true,
        generate: async () => {
          geminiCalls += 1;
          throw new Error('Gemini 503');
        },
      },
      openai: {
        isConfigured: () => true,
        generate: async () => {
          openaiCalls += 1;
          if (openaiCalls <= 2) {
            return { text: 'OpenAI fallback reply', usage: { promptTokens: 20, completionTokens: 10 } };
          }
          throw new Error('OpenAI timeout');
        },
      },
    },
  });

  const localResult = {
    reply: 'Local KB fallback reply',
    actions: [{ type: 'NAVIGATE', label: 'Payments', path: '/payments' }],
    docId: 'doc_payments_installments',
    confidenceBand: 'HIGH',
    suggestTicket: null,
  };

  // Call 1: Gemini fails -> OpenAI succeeds
  const r1 = await orchestrator.generate({
    systemPrompt: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    localResult,
    providerOrder: ['gemini', 'openai', 'local'],
  });
  assert.equal(r1.source, 'openai');
  assert.equal(r1.reply, 'OpenAI fallback reply');
  assert.equal(geminiCalls, 1);

  // Call 2 & 3: Gemini fails 2 more times (total 3 -> circuit opens for Gemini); OpenAI succeeds on #2, fails on #3
  await orchestrator.generate({ systemPrompt: 'sys', messages: [{ role: 'user', content: 'hi' }], localResult });
  const r3 = await orchestrator.generate({ systemPrompt: 'sys', messages: [{ role: 'user', content: 'hi' }], localResult });
  assert.equal(geminiCalls, 3);
  assert.equal(r3.source, 'built-in');
  assert.equal(r3.reply, 'Local KB fallback reply');

  // Call 4 (within 60s cooldown): Gemini circuit is OPEN, so geminiCalls stays 3!
  const r4 = await orchestrator.generate({ systemPrompt: 'sys', messages: [{ role: 'user', content: 'hi' }], localResult });
  assert.equal(geminiCalls, 3);
  assert.equal(r4.source, 'built-in');

  // Advance clock past 60s cooldown -> Gemini circuit closes for probe
  now += 61000;
  await orchestrator.generate({ systemPrompt: 'sys', messages: [{ role: 'user', content: 'hi' }], localResult });
  assert.equal(geminiCalls, 4);
});

test('aiOrchestrator enforces daily token budget cutoff', async () => {
  let providerCalls = 0;
  const orchestrator = createOrchestrator({
    dailyTokenLimit: 50,
    providers: {
      gemini: {
        isConfigured: () => true,
        generate: async () => {
          providerCalls += 1;
          return { text: 'Gemini ok', usage: { promptTokens: 30, completionTokens: 25 } };
        },
      },
    },
  });

  const res1 = await generateAssistantReply({
    message: 'How do I complete KYC?',
    orchestrator,
  });
  assert.equal(res1.source, 'gemini');
  assert.equal(providerCalls, 1);

  // Budget (55 >= 50) now exceeded -> routes straight to built-in KB without calling provider
  const res2 = await generateAssistantReply({
    message: 'How do I complete KYC?',
    orchestrator,
  });
  assert.equal(res2.source, 'built-in');
  assert.equal(providerCalls, 1);
});
