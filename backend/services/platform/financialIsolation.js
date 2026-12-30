const FORBIDDEN_FINANCIAL_KEYS = new Set([
  'balance',
  'wallet',
  'wallets',
  'wallet_id',
  'transactions',
  'payments',
  'payment_id',
  'amount_due',
  'amount_paid',
  'late_fee',
  'penalties',
  'penalty',
  'chit_value',
  'monthly_installment',
  'post_availing_installment',
  'late_fee_rate',
  'admin_commission_rate',
  'admin_commission_amount',
  'reserve_rate',
  'unpaid_streak',
  'total_missed_count',
  'has_won_auction',
  'account_number_encrypted',
  'account_number_masked',
  'ifsc_code',
  'upi_id',
  'bank_name',
  'account_holder_name',
  'winning_payout',
  'winner_payout',
  'bid_amount',
  'discount_amount',
  'reserve_amount',
  'aadhaar_number_hash',
  'pan_number_hash',
  'password_hash',
  'refresh_token_hash',
  'mfa_secret_encrypted',
  'merit_score',
  // Batch 1 & Group Accounting keys
  'utr_number',
  'utr_normalized',
  'reference_number',
  'receipt_number',
  'confirmed_principal',
  'confirmed_fine',
  'outstanding_amount',
  'dividend_credit_applied',
  'net_payable_amount',
  'recorded_disbursed_amount',
  'confirmed_disbursed_amount',
  'cash_balance',
  'upi_balance',
  'bank_balance',
  'cash_variance',
  'upi_variance',
  'bank_variance',
  'expected_cash_balance',
  'actual_cash_balance',
  'dispute_reason',
  'original_amount',
  'applied_amount',
  // Batch 2 method-change, consent, residual, recovery & custody keys
  'dividend_credit_id',
  'residual_payout_id',
  'disbursement_id',
  'change_request_id',
  'payout_source_type',
  'authorized_amount',
  'consumed_amount',
  'proposal_reason',
  'member_decision_note',
  'withdrawal_reason',
  'consent_evidence_ref',
  'organizer_auth_reference',
  'consent_auth_method',
  'consent_status',
  'method_change_request_id',
  'requested_method',
  'original_agreed_method',
  'original_reservation_preference',
  'source_reservation_preference',
  'reservation_preference',
  'recovered_amount',
  'recovery_method',
  'recovery_reason',
  'evidence_type',
  'evidence_reference',
  'evidence_notes',
  'ref_normalized',
  'active_ref_lock',
  'destination_masked',
  'failure_reason',
  'reversal_reason',
  'obligation_amount',
  'confirmed_paid_amount',
  'pending_ack_amount',
  'pending_transfer_not_debited_amount',
  'pending_transfer_debited_amount',
  // Batch 3 prize, commission, advance, transfer & reconciliation keys
  'commission_obligation_id',
  'advance_id',
  'final_settlement_chit_id',
  'transfer_id',
  'reconciliation_id',
  'ledger_entry_id',
  'gross_commission_amount',
  'claimed_amount',
  'received_amount',
  'repaid_unconsumed_amount',
  'repaid_recovered_amount',
  'pending_repayment_amount',
  'consumed_outstanding',
  'unconsumed_remaining',
  'expected_bank_balance',
  'reported_cash_balance',
  'reported_bank_balance',
  'bank_variance',
  'closing_commission_amount',
  'closing_surplus_amount',
  'net_prize_obligation',
  'offset_withheld_amount',
  'outstanding_to_disburse',
  'disputed_amount',
  'outstanding_to_disburse',
  'residual_obligation_amount',
  'residual_disbursed_amount',
  'residual_confirmed_amount',
  'remaining_amount',
  'cash_on_hand',
  'total_group_funds',
  'total_held_reserves',
  'total_unencumbered_available',
  // Batch 4 Internal Treasury Conversions
  'treasury_conversion_id',
  'conversion_id',
  'treasury_bank_to_cash',
  'treasury_cash_to_bank',
]);

const FORBIDDEN_FINANCIAL_MEMBER_STATUSES = new Set([
  'PAID_CURRENT',
  'LATE_PAYMENT',
  'DEFAULTER',
  'DEFAULTED',
]);

const USER_DIRECTORY_COLUMNS = [
  'u.user_id',
  'u.name',
  'u.phone',
  'u.email',
  'u.role',
  'u.verification_status',
  'u.account_status',
  'u.is_email_verified',
  'u.is_phone_verified',
  'u.preferred_language',
  'u.created_at',
  'u.deactivated_at',
].join(', ');

const KYC_SUMMARY_COLUMNS = [
  'k.status AS kyc_status',
  'k.aadhaar_verified',
  'k.pan_verified',
  'k.verification_environment',
  'k.submitted_at AS kyc_submitted_at',
  'k.verified_at AS kyc_verified_at',
].join(', ');

const CHIT_MEMBERSHIP_NON_FINANCIAL_COLUMNS = [
  'c.chit_id',
  'c.group_name',
  'c.type',
  'c.chit_format',
  'c.status AS group_status',
  'c.start_date',
  'c.end_date',
  'c.duration_months',
  'c.total_members',
  'cm.assigned_month',
  'cm.status AS raw_member_status',
  'cm.joined_at',
].join(', ');

function mapMembershipParticipationStatus(rawStatus, parentChitStatus = null) {
  if (rawStatus === 'INVITED') return 'INVITED';
  if (rawStatus === 'DOCS_PENDING') return 'PENDING_VERIFICATION';
  if (rawStatus === 'COMPLETED' || ['COMPLETED', 'CLOSED'].includes(parentChitStatus)) {
    return 'COMPLETED';
  }
  if (
    [
      'ACCEPTED',
      'VERIFIED',
      'ACTIVE',
      'PAID_CURRENT',
      'LATE_PAYMENT',
      'DEFAULTER',
      'DEFAULTED',
    ].includes(rawStatus)
  ) {
    return 'ACTIVE';
  }
  return 'UNKNOWN';
}

function maskEmail(email) {
  if (!email || typeof email !== 'string') return null;
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}${'*'.repeat(Math.max(3, local.length - visible.length))}@${domain}`;
}

function maskPhone(phone) {
  if (!phone || typeof phone !== 'string') return null;
  const trimmed = phone.trim();
  if (trimmed.length <= 4) return '*'.repeat(trimmed.length);
  const tail = trimmed.slice(-4);
  const prefix = trimmed.startsWith('+') ? trimmed.slice(0, 3) : '';
  const maskedLen = Math.max(4, trimmed.length - prefix.length - tail.length);
  return `${prefix}${'*'.repeat(maskedLen)}${tail}`;
}

function projectUserContact({ email = null, phone = null }, staffPermissions = []) {
  const granted = new Set(Array.isArray(staffPermissions) ? staffPermissions : []);
  const canReadEmail = granted.has('platform.users.contact.email.read');
  const canReadPhone = granted.has('platform.users.contact.phone.read');
  const canReadFull = granted.has('platform.users.contact.full.read');

  let emailValue = null;
  let emailVisibility = 'HIDDEN';
  if (canReadEmail && canReadFull) {
    emailValue = email || null;
    emailVisibility = 'FULL';
  } else if (canReadEmail) {
    emailValue = maskEmail(email);
    emailVisibility = 'MASKED';
  }

  let phoneValue = null;
  let phoneVisibility = 'HIDDEN';
  if (canReadPhone && canReadFull) {
    phoneValue = phone || null;
    phoneVisibility = 'FULL';
  } else if (canReadPhone) {
    phoneValue = maskPhone(phone);
    phoneVisibility = 'MASKED';
  }

  return {
    email: emailValue,
    phone: phoneValue,
    contact_visibility: {
      email: emailVisibility,
      phone: phoneVisibility,
    },
  };
}

function sanitizePlatformUserRecord(row, kycRow = null, staffPermissions = []) {
  if (!row) return null;
  const kyc = kycRow || row;
  const contact = projectUserContact({ email: row.email, phone: row.phone }, staffPermissions);
  return {
    user_id: Number(row.user_id),
    name: row.name,
    phone: contact.phone,
    email: contact.email,
    contact_visibility: contact.contact_visibility,
    role: row.role,
    verification_status: row.verification_status,
    account_status: row.account_status,
    is_email_verified: Boolean(row.is_email_verified),
    is_phone_verified: Boolean(row.is_phone_verified),
    preferred_language: row.preferred_language || 'en',
    created_at: row.created_at || null,
    deactivated_at: row.deactivated_at || null,
    kyc_summary: {
      status: kyc.kyc_status || 'NOT_STARTED',
      aadhaar_verified: Boolean(kyc.aadhaar_verified),
      pan_verified: Boolean(kyc.pan_verified),
      verification_environment: kyc.verification_environment || null,
      submitted_at: kyc.kyc_submitted_at || null,
      verified_at: kyc.kyc_verified_at || null,
    },
  };
}

function sanitizePlatformMembership(row) {
  if (!row) return null;
  return {
    chit_id: Number(row.chit_id),
    group_name: row.group_name,
    type: row.type,
    chit_format: row.chit_format,
    group_status: row.group_status,
    start_date: row.start_date || null,
    end_date: row.end_date || null,
    duration_months: Number(row.duration_months),
    total_members: Number(row.total_members),
    assigned_month: row.assigned_month === null || row.assigned_month === undefined ? null : Number(row.assigned_month),
    participation_status: mapMembershipParticipationStatus(
      row.raw_member_status || row.status,
      row.group_status
    ),
    joined_at: row.joined_at || null,
  };
}

function assertNoFinancialFields(payload, pathPrefix = '$') {
  if (payload === null || payload === undefined) return payload;
  if (payload instanceof Date) return payload;
  if (Array.isArray(payload)) {
    payload.forEach((item, index) => assertNoFinancialFields(item, `${pathPrefix}[${index}]`));
    return payload;
  }
  if (typeof payload !== 'object') return payload;

  for (const [key, value] of Object.entries(payload)) {
    const normalizedKey = String(key).toLowerCase();
    const fieldPath = `${pathPrefix}.${key}`;
    if (FORBIDDEN_FINANCIAL_KEYS.has(normalizedKey)) {
      throw Object.assign(
        new Error(`Financial or restricted field "${fieldPath}" is blocked from Command Center output.`),
        { code: 'FINANCIAL_ISOLATION_VIOLATION' }
      );
    }
    if (
      typeof value === 'string' &&
      ['status', 'participation_status', 'raw_member_status', 'member_status'].includes(normalizedKey) &&
      FORBIDDEN_FINANCIAL_MEMBER_STATUSES.has(value.toUpperCase())
    ) {
      throw Object.assign(
        new Error(`Financial member status "${value}" at "${fieldPath}" is blocked from Command Center output.`),
        { code: 'FINANCIAL_ISOLATION_VIOLATION' }
      );
    }
    if (value && typeof value === 'object') {
      assertNoFinancialFields(value, fieldPath);
    }
  }
  return payload;
}

const CUSTOMER_FINANCIAL_TEXT_PATTERNS = [
  { label: 'Aadhaar number', re: /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/ },
  { label: 'PAN number', re: /\b[A-Z]{5}\d{4}[A-Z]\b/i },
  { label: 'IFSC code', re: /\b[A-Z]{4}0[A-Z0-9]{6}\b/ },
  { label: 'UPI handle', re: /[a-z0-9._-]{3,}@(okicici|okhdfcbank|okaxis|oksbi|ybl|ibl|axl|paytm|upi|icici|hdfcbank|sbi)\b/i },
  { label: 'bank account reference', re: /\b(?:account|acct|a\/c)[\s#:.-]*\d{9,18}\b/i },
  { label: 'UTR/RRN reference', re: /\b(?:utr|rrn)[\s#:.-]*[a-z0-9]{10,24}\b/i },
];

const CURRENCY_AMOUNT_RE = /(?:₹\s*\d[\d,]*(?:\.\d{1,2})?|\b(?:rs\.?|inr)\s*\d[\d,]*(?:\.\d{1,2})?\b)/i;
const CUSTOMER_CHIT_MONEY_CONTEXT_RE =
  /\b(?:member|chit|installments?|emis?|auctions?|bids?|winners?|payouts?|dividends?|commissions?|wallets?|dues?|overdues?|penalt(?:y|ies)|fines?|defaulters?|subscribers?)\b/i;

function assertSafeOperationalText(text, fieldLabel = 'Text') {
  if (text === null || text === undefined) return '';
  const str = String(text).trim();
  if (!str) return '';
  for (const rule of CUSTOMER_FINANCIAL_TEXT_PATTERNS) {
    if (rule.re.test(str)) {
      throw Object.assign(
        new Error(`${fieldLabel} must not contain customer financial or sensitive PII (${rule.label}).`),
        { status: 400, code: 'FINANCIAL_ISOLATION_VIOLATION' }
      );
    }
  }
  if (CURRENCY_AMOUNT_RE.test(str) && CUSTOMER_CHIT_MONEY_CONTEXT_RE.test(str)) {
    throw Object.assign(
      new Error(`${fieldLabel} must not disclose customer chit or member financial amounts.`),
      { status: 400, code: 'FINANCIAL_ISOLATION_VIOLATION' }
    );
  }
  return str;
}

module.exports = {
  FORBIDDEN_FINANCIAL_KEYS,
  FORBIDDEN_FINANCIAL_MEMBER_STATUSES,
  USER_DIRECTORY_COLUMNS,
  KYC_SUMMARY_COLUMNS,
  CHIT_MEMBERSHIP_NON_FINANCIAL_COLUMNS,
  maskEmail,
  maskPhone,
  projectUserContact,
  mapMembershipParticipationStatus,
  sanitizePlatformUserRecord,
  sanitizePlatformMembership,
  assertNoFinancialFields,
  assertSafeOperationalText,
};
