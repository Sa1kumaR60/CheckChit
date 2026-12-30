// Implement an approved email provider adapter here. No provider is enabled implicitly.
// send({ idempotencyKey, email, subject, template, language, variables, message }) must return
// { reference, status: 'ACCEPTED' | 'DELIVERED' | 'SENT' }.
// Optional safe-retry / reconciliation capabilities:
// - supportsIdempotency: boolean (set true ONLY if send() deduplicates repeated calls with the same idempotencyKey)
// - lookup({ idempotencyKey, reference }) => Promise<{ status: 'SENT' | 'ACCEPTED' | 'DELIVERED' | 'NOT_FOUND', reference? } | null>
function getEmailProvider() {
  return null;
}

module.exports = { getEmailProvider };
