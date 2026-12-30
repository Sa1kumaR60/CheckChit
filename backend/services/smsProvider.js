// Implement an approved provider adapter here. No provider is enabled implicitly.
// send({idempotencyKey, phone, template, language, variables, message}) must return
// { reference, status: 'ACCEPTED' | 'DELIVERED' }. A timeout is NOT delivery failure.
// Optional for Command Center campaign recovery:
// - supportsIdempotency: boolean (true ONLY if repeated send() with same idempotencyKey deduplicates on provider)
// - lookup({ idempotencyKey, reference }) => Promise<{ status: 'ACCEPTED' | 'DELIVERED' | 'SENT' | 'NOT_FOUND', reference? } | null>
function getSmsProvider() { return null; }
module.exports = { getSmsProvider };
