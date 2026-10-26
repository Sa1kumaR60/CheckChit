// Implement an approved provider adapter here. No provider is enabled implicitly.
// send({idempotencyKey, phone, template, language, variables, message}) must return
// { reference, status: 'ACCEPTED' | 'DELIVERED' }. A timeout is NOT delivery failure.
function getSmsProvider() { return null; }
module.exports = { getSmsProvider };
