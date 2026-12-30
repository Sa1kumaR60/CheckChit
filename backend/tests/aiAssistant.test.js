const test = require('node:test');
const assert = require('node:assert/strict');
const {
  generateAssistantReply,
  getSuggestionsForContext,
  buildLocalReply,
} = require('../services/aiAssistantService');

test('getSuggestionsForContext returns route-specific starter questions', () => {
  const auctionSuggestions = getSuggestionsForContext({ currentPath: '/auctions', role: 'MEMBER' });
  assert.ok(Array.isArray(auctionSuggestions));
  assert.ok(auctionSuggestions.some((q) => /auction|bid/i.test(q)));

  const chitDetailSuggestions = getSuggestionsForContext({ currentPath: '/chits/42', role: 'MEMBER' });
  assert.ok(chitDetailSuggestions.some((q) => /group|chat|auction/i.test(q)));
});

test('buildLocalReply answers common Checkchit doubts with relevant actions', () => {
  const kyc = buildLocalReply({ message: 'How do I complete DigiLocker KYC?', currentPath: '/profile' });
  assert.equal(kyc.source, 'built-in');
  assert.match(kyc.reply, /Profile/i);
  assert.ok(kyc.actions.some((a) => a.path === '/profile'));

  const auction = buildLocalReply({ message: 'How does discount bidding work in auctions?', currentPath: '/auctions' });
  assert.match(auction.reply, /discount/i);
  assert.ok(auction.actions.some((a) => a.path === '/auctions'));
});

test('generateAssistantReply blocks sensitive credential sharing and rejects empty input', async () => {
  await assert.rejects(() => generateAssistantReply({ message: '   ' }), /Message is required/);

  const sensitive = await generateAssistantReply({
    message: 'My password is secret123 and otp is 4567',
    currentPath: '/',
  });
  assert.match(sensitive.reply, /do not share passwords/i);
  assert.ok(sensitive.actions.some((a) => a.path === '/security'));
});

test('generateAssistantReply works in built-in mode when no external API key is configured', async () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevOpenAI = process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;

  try {
    const res = await generateAssistantReply({
      message: 'Where can I pay my monthly installment?',
      currentPath: '/member',
      role: 'MEMBER',
      locale: 'en',
    });
    assert.equal(res.source, 'built-in');
    assert.match(res.reply, /Payments/i);
    assert.ok(res.actions.some((a) => a.path === '/payments'));
  } finally {
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
    if (prevOpenAI !== undefined) process.env.OPENAI_API_KEY = prevOpenAI;
  }
});
