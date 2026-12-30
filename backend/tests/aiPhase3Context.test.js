const test = require('node:test');
const assert = require('node:assert/strict');

const { getAuthoritativeContext } = require('../services/ai/aiContextService');
const { generateAssistantReply } = require('../services/aiAssistantService');

function makeMockRepo() {
  const calls = [];
  return {
    calls,
    async getUserKycSummary(_db, userId) {
      calls.push({ fn: 'getUserKycSummary', userId });
      return { verification_status: 'PENDING' };
    },
    async getUserWalletSummary(_db, userId) {
      calls.push({ fn: 'getUserWalletSummary', userId });
      return { balance: 1500, held_balance: 200 };
    },
    async getMemberDashboardData(_db, memberId) {
      calls.push({ fn: 'getMemberDashboardData', memberId });
      return {
        user_profile: { user_id: memberId, name: 'Member A', merit_score: 96, verification_status: 'VERIFIED' },
        totals: { joinedChits: 2, pendingDues: 5000, penaltyTotal: 100, activeDefaulters: 0 },
        open_auctions: [{ auction_id: 11 }],
        memberships: [
          {
            group_name: 'Gold Chit',
            status: 'ACTIVE',
            summary: { pendingDues: 5000, unpaidInstallments: [3] },
          },
        ],
      };
    },
    async getMemberPendingInvitationsCount(_db, userId) {
      calls.push({ fn: 'getMemberPendingInvitationsCount', userId });
      return 1;
    },
    async getAdminDashboardData(_db, adminId) {
      calls.push({ fn: 'getAdminDashboardData', adminId });
      return {
        totals: { totalChits: 3, totalMembers: 28, totalDefaulters: 2, totalLatePayments: 4 },
        finance: { pending_installments: 25000 },
        open_auctions: [{ auction_id: 21 }, { auction_id: 22 }],
        chits: [
          {
            group_name: 'Operator Group 1',
            status: 'ACTIVE',
            joined_members: 10,
            pending_installments: 10000,
            open_auction_count: 1,
          },
        ],
      };
    },
    async getAdminPendingInvitationsCount(_db, adminId) {
      calls.push({ fn: 'getAdminPendingInvitationsCount', adminId });
      return 4;
    },
  };
}

test('aiContextService returns null for guests and SUPPORT_ADMIN without querying financial repos', async () => {
  const repo = makeMockRepo();
  const guestCtx = await getAuthoritativeContext({ user: null, intent: 'payments', dbPromise: {}, repo });
  assert.equal(guestCtx, null);

  const supportCtx = await getAuthoritativeContext({
    user: { id: 99, role: 'SUPPORT_ADMIN' },
    intent: 'payments',
    dbPromise: {},
    repo,
  });
  assert.equal(supportCtx, null);
  assert.equal(repo.calls.length, 0);
});

test('aiContextService scopes MEMBER context strictly to user_id and intent', async () => {
  const repo = makeMockRepo();

  const kycCtx = await getAuthoritativeContext({
    user: { id: 12, role: 'MEMBER' },
    intent: 'kyc',
    dbPromise: {},
    repo,
  });
  assert.deepEqual(kycCtx, { role: 'MEMBER', intent: 'kyc', verificationStatus: 'PENDING' });
  assert.equal(repo.calls.length, 1);
  assert.equal(repo.calls[0].userId, 12);

  const walletCtx = await getAuthoritativeContext({
    user: { id: 12, role: 'MEMBER' },
    intent: 'wallet',
    dbPromise: {},
    repo,
  });
  assert.equal(walletCtx, null);
});

test('aiContextService scopes ADMIN context strictly to admin_id owned groups', async () => {
  const repo = makeMockRepo();
  const adminCtx = await getAuthoritativeContext({
    user: { id: 55, role: 'ADMIN' },
    intent: 'payments',
    dbPromise: {},
    repo,
  });

  assert.equal(adminCtx.role, 'ADMIN');
  assert.equal(adminCtx.ownedChitsCount, 3);
  assert.equal(adminCtx.pendingInstallmentsAmount, 25000);
  assert.equal(adminCtx.openAuctionsCount, 2);
  assert.equal(repo.calls[0].adminId, 55);
  assert.equal(repo.calls[1].adminId, 55);
});

test('generateAssistantReply grounds member payment claims with authoritative unpaid status and operator verification note', async () => {
  const repo = makeMockRepo();
  const contextService = require('../services/ai/aiContextService');
  const wrappedContextService = {
    ...contextService,
    getAuthoritativeContext: (args) => contextService.getAuthoritativeContext({ ...args, dbPromise: {}, repo }),
  };

  const res = await generateAssistantReply({
    message: 'I already paid my monthly installment via UPI, why is it still unpaid?',
    userId: 12,
    role: 'MEMBER',
    currentPath: '/payments',
    contextService: wrappedContextService,
  });

  assert.equal(res.source, 'built-in');
  assert.match(res.reply, /5,000/);
  assert.match(res.reply, /operator verifies and records it/i);
});

test('generateAssistantReply keeps general Admin how-to replies focused without dumping group summaries or Member links', async () => {
  const repo = makeMockRepo();
  const contextService = require('../services/ai/aiContextService');
  const wrappedContextService = {
    ...contextService,
    getAuthoritativeContext: (args) => contextService.getAuthoritativeContext({ ...args, dbPromise: {}, repo }),
  };

  const howToCreate = await generateAssistantReply({
    message: 'How do I create a new chit group?',
    userId: 55,
    role: 'ADMIN',
    currentPath: '/admin',
    contextService: wrappedContextService,
  });
  assert.match(howToCreate.reply, /Create Chit/);
  assert.doesNotMatch(howToCreate.reply, /owned groups summary/i);
  assert.ok(!howToCreate.actions.some((a) => a.path === '/member'));

  const groupCount = await generateAssistantReply({
    message: 'How many chits currently I am running?',
    userId: 55,
    role: 'ADMIN',
    currentPath: '/admin',
    contextService: wrappedContextService,
  });
  assert.match(groupCount.reply, /3 chit group\(s\)/);
  assert.match(groupCount.reply, /Operator Group 1/);
  assert.doesNotMatch(groupCount.reply, /pending installments/i);
  assert.ok(!groupCount.actions.some((a) => a.path === '/member'));
});
