const defaultRepo = require('../../repositories/financeSummaryRepo');

const FINANCE_OR_GROUP_INTENTS = new Set([
  'payments',
  'auctions',
  'join_chit',
  'invite_members',
  'create_chit',
  'group_status',
]);

async function getAuthoritativeContext({
  user,
  intent,
  dbPromise,
  repo = defaultRepo,
} = {}) {
  if (!user?.id || !['MEMBER', 'ADMIN'].includes(user.role)) {
    return null;
  }
  const activeDb = dbPromise || require('../../db').promise();

  if (intent === 'kyc') {
    const kyc = await repo.getUserKycSummary(activeDb, user.id);
    if (!kyc) return null;
    return {
      role: user.role,
      intent,
      verificationStatus: kyc.verification_status,
    };
  }

  if (!FINANCE_OR_GROUP_INTENTS.has(intent)) {
    return null;
  }

  if (user.role === 'MEMBER') {
    const [dashboard, pendingInvitations] = await Promise.all([
      repo.getMemberDashboardData(activeDb, user.id),
      repo.getMemberPendingInvitationsCount(activeDb, user.id),
    ]);

    return {
      role: 'MEMBER',
      intent,
      verificationStatus: dashboard.user_profile?.verification_status || 'PENDING',
      meritScore: Number(dashboard.user_profile?.merit_score ?? 100),
      joinedChits: Number(dashboard.totals?.joinedChits || 0),
      pendingDues: Number(dashboard.totals?.pendingDues || 0),
      penaltyTotal: Number(dashboard.totals?.penaltyTotal || 0),
      activeDefaulters: Number(dashboard.totals?.activeDefaulters || 0),
      pendingInvitations: Number(pendingInvitations || 0),
      openAuctionsCount: Array.isArray(dashboard.open_auctions) ? dashboard.open_auctions.length : 0,
      chits: (dashboard.memberships || []).slice(0, 5).map((m) => ({
        groupName: m.group_name,
        status: m.status,
        pendingDues: Number(m.summary?.pendingDues || 0),
        unpaidInstallments: m.summary?.unpaidInstallments || [],
      })),
    };
  }

  // ADMIN (Chit Operator) — strictly scoped to chits where admin_id = user.id
  const [dashboard, pendingInvitations] = await Promise.all([
    repo.getAdminDashboardData(activeDb, user.id),
    repo.getAdminPendingInvitationsCount(activeDb, user.id),
  ]);

  const activeStatuses = new Set(['ACTIVE', 'AUCTION_RUNNING', 'PAYMENT_COLLECTION']);
  const allChits = dashboard.chits || [];
  const activeChitsCount = allChits.filter((c) => activeStatuses.has(c.status)).length;

  return {
    role: 'ADMIN',
    intent,
    ownedChitsCount: Number(dashboard.totals?.totalChits || 0),
    activeChitsCount,
    totalMembers: Number(dashboard.totals?.totalMembers || 0),
    totalDefaulters: Number(dashboard.totals?.totalDefaulters || 0),
    pendingInstallmentsAmount: Number(dashboard.finance?.pending_installments || 0),
    openAuctionsCount: Array.isArray(dashboard.open_auctions) ? dashboard.open_auctions.length : 0,
    pendingInvitations: Number(pendingInvitations || 0),
    chits: allChits.slice(0, 8).map((c) => ({
      groupName: c.group_name,
      status: c.status,
      joinedMembers: Number(c.joined_members || 0),
      pendingInstallments: Number(c.pending_installments || 0),
      openAuctionCount: Number(c.open_auction_count || 0),
    })),
  };
}

function formatContextForPrompt(ctx) {
  if (!ctx) return '';
  return `<verified_account_context>\n${JSON.stringify(ctx)}\n</verified_account_context>`;
}

function wantsPersonalData(message, intent) {
  const text = String(message || '').toLowerCase();
  if (intent === 'group_status') {
    return /\b(how many|am i running|do i manage|which|list|my|current|currently|status)\b/.test(
      text
    );
  }
  const isPureHowTo = /\bhow\s+(?:do|to|does|can)\b/.test(text) && !/\b(how many|my|status|pending|balance|dues)\b/.test(text);
  if (isPureHowTo) return false;
  return /\b(my|mine|i|am i|do i|have i|currently|how many|which|status|balance|dues|pending|unpaid|open|naa|naaku|mera|meri|entha|kitna|kitne|inka)\b/.test(
    text
  );
}

function formatBuiltInContextSummary(ctx, message = '') {
  if (!ctx || !wantsPersonalData(message, ctx.intent)) return '';

  if (ctx.intent === 'kyc') {
    return `\n\nYour current account KYC status: ${ctx.verificationStatus}.`;
  }
  if (ctx.intent === 'wallet') {
    return `\n\nYour current Wallet balance: ₹${ctx.walletBalance.toLocaleString('en-IN')} available (₹${ctx.heldBalance.toLocaleString('en-IN')} held).`;
  }

  if (ctx.role === 'MEMBER') {
    if (ctx.intent === 'group_status' || ctx.intent === 'join_chit') {
      const list = (ctx.chits || []).length
        ? '\n' + ctx.chits.map((c) => `• ${c.groupName} — ${c.status}`).join('\n')
        : '';
      return `\n\nYou are currently in ${ctx.joinedChits} chit group(s) and have ${ctx.pendingInvitations} pending invitation(s).${list}`;
    }
    if (ctx.intent === 'payments') {
      const statusNote =
        ctx.pendingDues > 0
          ? `You currently have ₹${ctx.pendingDues.toLocaleString('en-IN')} in recorded unpaid dues across ${ctx.joinedChits} joined chit(s) (Merit Score: ${ctx.meritScore}). If you already transferred money to your operator, it will show as paid once your operator verifies and records it.`
          : `All your currently due installments are recorded as paid across ${ctx.joinedChits} joined chit(s) (Merit Score: ${ctx.meritScore}).`;
      return `\n\n${statusNote}`;
    }
    if (ctx.intent === 'auctions') {
      return `\n\nYou currently have ${ctx.openAuctionsCount} open auction(s) in your joined chits, and your KYC status is ${ctx.verificationStatus}.`;
    }
  }

  if (ctx.role === 'ADMIN') {
    if (ctx.intent === 'group_status') {
      const lines = (ctx.chits || []).map(
        (c) => `• ${c.groupName} — Status: ${c.status} (${c.joinedMembers} joined member(s))`
      );
      const hasWaitingConfig = (ctx.chits || []).some((c) => c.status === 'WAITING_CONFIG');
      const tip = hasWaitingConfig
        ? '\n\nGroups in WAITING_CONFIG need monthly rules/member slots completed and activated from the group page before they become ACTIVE.'
        : '';
      return `\n\nLive Account Summary: You currently manage ${ctx.ownedChitsCount} chit group(s) (${ctx.activeChitsCount} active/running):${
        lines.length ? '\n' + lines.join('\n') : ''
      }${tip}`;
    }
    if (ctx.intent === 'payments') {
      return `\n\nPending installments across your owned groups: ₹${ctx.pendingInstallmentsAmount.toLocaleString('en-IN')} (${ctx.totalDefaulters} defaulter(s)).`;
    }
    if (ctx.intent === 'auctions') {
      return `\n\nCurrently open auctions in your owned groups: ${ctx.openAuctionsCount}.`;
    }
    if (ctx.intent === 'invite_members') {
      return `\n\nYou currently have ${ctx.pendingInvitations} pending invitation(s) awaiting member response.`;
    }
  }

  return '';
}

module.exports = {
  getAuthoritativeContext,
  formatContextForPrompt,
  formatBuiltInContextSummary,
  wantsPersonalData,
};
