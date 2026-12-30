const BLOCK_PATTERNS = [
  /\b(?:password|passwd|pwd)\s*(?:is|:|=)?\s*\S+/i,
  /\b(?:otp|one[-\s]?time\s*password|verification\s*code)\s*(?:is|:|=)?\s*\d{4,8}\b/i,
  /\b\d{4,8}\s*(?:is\s+my\s+)?(?:otp|verification\s+code)\b/i,
  /\b(?:mpin|upi\s*pin|atm\s*pin|cvv|cvc|pin)\s*(?:is|:|=)?\s*\d{3,6}\b/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b(?:jwt_secret|api_key|secret_key)\s*(?:is|:|=)?\s*\S+/i,
];

const AADHAAR_REGEX = /(?<![A-Za-z0-9_#-])(?<!(?:TX|CHK|REF|PAY|INV|UTR|ORD)[-\s:]?)\b[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}\b/gi;
const PAN_REGEX = /\b[A-Za-z]{5}\d{4}[A-Za-z]\b/g;
const IFSC_REGEX = /\b[A-Za-z]{4}0[A-Za-z0-9]{6}\b/g;
const CARD_OR_ACCOUNT_REGEX = /(?<![A-Za-z0-9_#-])(?<!(?:TX|CHK|REF|PAY|INV|UTR|ORD)[-\s:]?)\b\d{11,19}\b/gi;

function redactSensitiveText(text) {
  let sanitized = String(text || '');
  let redacted = false;

  const replaceWithTag = (regex, tag) => {
    sanitized = sanitized.replace(regex, () => {
      redacted = true;
      return tag;
    });
  };

  replaceWithTag(AADHAAR_REGEX, '[REDACTED_AADHAAR]');
  replaceWithTag(PAN_REGEX, '[REDACTED_PAN]');
  replaceWithTag(IFSC_REGEX, '[REDACTED_IFSC]');
  replaceWithTag(CARD_OR_ACCOUNT_REGEX, '[REDACTED_ACCOUNT]');

  return { sanitized, redacted };
}

function inspectAndSanitize(text) {
  const input = String(text || '');
  for (const pattern of BLOCK_PATTERNS) {
    if (pattern.test(input)) {
      return {
        blocked: true,
        redacted: false,
        sanitized: '',
        reason: 'BLOCKED_AUTH_SECRET',
      };
    }
  }

  const { sanitized, redacted } = redactSensitiveText(input);
  return {
    blocked: false,
    redacted,
    sanitized,
    reason: redacted ? 'REDACTED_PII' : null,
  };
}

module.exports = {
  inspectAndSanitize,
  redactSensitiveText,
};
