// Read-only checks. Never prints credentials or member records and never migrates data.
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
const mysql = require('mysql2/promise');
const required = {
  chits: ['chit_id', 'commission_model', 'admin_commission_amount'],
  user_kyc: ['policy_version', 'verification_environment', 'aadhaar_number_hash', 'pan_number_hash'],
  chit_members: ['member_id', 'assigned_month', 'status'],
  chit_member_slots: ['member_id', 'assigned_month', 'status'],
  admin_test_dates: ['admin_id', 'test_date'],
  installment_fine_policies: ['chit_id', 'policy_json'],
  auction_settings: ['chit_id', 'settings_json'],
  auction_sessions: ['auction_id', 'increment_amount', 'rules_json', 'mode', 'heartbeat_at', 'deadline_at', 'released_at', 'release_json'],
  auction_offers: ['auction_id', 'member_id', 'discount_amount', 'cancelled_reason'],
  auction_exits: ['auction_id', 'member_id'],
  payout_deductions: ['auction_id', 'chit_id', 'member_id', 'installment_number', 'principal', 'fine'],
  payout_funding: ['auction_id', 'chit_id', 'admin_id', 'amount', 'repaid'],
  fixed_payout_deductions: ['payout_id', 'chit_id', 'member_id', 'installment_number', 'principal', 'fine'],
  fixed_payout_funding: ['payout_id', 'chit_id', 'admin_id', 'amount', 'repaid'],
  fixed_payout_receipts: ['payout_id', 'receipt_json'],
};
async function main() {
  const c = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  try {
    const [columns] = await c.query('SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE()');
    const found = new Set(columns.map(row => `${row.TABLE_NAME}.${row.COLUMN_NAME}`));
    const missing = Object.entries(required).flatMap(([table, names]) => names.filter(name => !found.has(`${table}.${name}`)).map(name => `${table}.${name}`));
    const liveKyc = require('../services/kyc/kycPolicy').configuration({ ...process.env, NODE_ENV: 'production' });
    console.log(JSON.stringify({ localSchemaReady: missing.length === 0, missing,
      paymentProviderConfigured: Boolean(require('../services/paymentProvider').getPaymentProvider()),
      liveKycConfigured: liveKyc.available && liveKyc.mode === 'LIVE',
      testClockEnabledHere: require('../services/chitCalendar').enabled(),
      liveOperationReady: false,
      remaining: ['Select and integrate a payment provider; verify callbacks, bank reconciliation and payout failures.',
        'Configure and verify live KYC with the approved provider.',
        'Choose hosting, restore-test an encrypted backup, and verify deployment configuration.',
        'Complete the production operational and regulatory review before enabling real money.'] }, null, 2));
    if (missing.length) process.exitCode = 1;
    if (process.argv.includes('--require-live')) process.exitCode = 1;
  } finally { await c.end(); }
}
main().catch(error => { console.error('Readiness check failed:', error.code || 'Unable to inspect database'); process.exitCode = 1; });
