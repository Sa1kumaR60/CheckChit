const crypto = require("crypto");
const { compareNames } = require("../../utils/nameMatcher");

const POLICY_VERSION = 2;
const LIVE_PROVIDERS = new Set(["DIGILOCKER", "DIGILOCKER_SETU", "API_SETU"]);
const LIVE_SETTINGS = ["DIGILOCKER_CLIENT_ID", "DIGILOCKER_CLIENT_SECRET", "DIGILOCKER_REDIRECT_URI",
  "DIGILOCKER_AUTH_URL", "DIGILOCKER_TOKEN_URL", "DIGILOCKER_USER_URL", "DIGILOCKER_ISSUED_DOCS_URL",
  "DIGILOCKER_AADHAAR_URL", "DIGILOCKER_XML_URL", "KYC_HASH_PEPPER"];
const MESSAGES = {
  USER_CANCELLED: "Verification cancelled. You can start again when ready.",
  SESSION_EXPIRED: "Your verification session expired. Please start again.",
  SESSION_REPLACED: "A newer verification session was started. Please use that session.",
  PROVIDER_UNAVAILABLE: "DigiLocker is temporarily unavailable. Please try again later.",
  MISSING_AADHAAR: "Aadhaar identity evidence is required. Make it available in DigiLocker and consent to sharing it.",
  MISSING_PAN: "An issued PAN document is required. Fetch it into DigiLocker and consent to sharing it.",
  DOCUMENT_MISMATCH: "The Aadhaar and PAN identity details do not match. Correct the source records and try again.",
  INVALID_EVIDENCE: "The identity evidence could not be validated. Please start again.",
  DUPLICATE_IDENTITY: "This identity is already linked to an account. Recover that account instead of creating another.",
  IDENTITY_CHANGED: "This account is already linked to a different identity. Recover the original account.",
  REVERIFICATION_REQUIRED: "Please complete the new DigiLocker process with both Aadhaar and PAN.",
};

function configuration(env = process.env) {
  const requested = String(env.KYC_PROVIDER || (env.NODE_ENV === "production" ? "DISABLED" : "MOCK")).toUpperCase();
  if (requested === "MOCK") {
    return { provider: "MOCK", mode: "SIMULATED", available: [undefined, "development", "test"].includes(env.NODE_ENV), policyVersion: POLICY_VERSION };
  }
  const available = LIVE_PROVIDERS.has(requested) && env.KYC_LIVE_ENABLED === "true" &&
    LIVE_SETTINGS.every(key => Boolean(env[key])) && env.KYC_HASH_PEPPER.length >= 32;
  return { provider: "DIGILOCKER_SETU", mode: "LIVE", available, policyVersion: POLICY_VERSION };
}

function keyedHash(type, value, mode, env = process.env) {
  const pepper = env.KYC_HASH_PEPPER || (mode === "SIMULATED" && env.NODE_ENV !== "production"
    ? "local-simulator-only-pepper-never-use-for-live-identities" : "");
  if (pepper.length < 32) throw new Error("KYC_HASH_PEPPER must contain at least 32 characters");
  return crypto.createHmac("sha256", pepper).update(`${mode}:${type}:${String(value).trim().toUpperCase()}`).digest("hex");
}

function isEligible(record, config = configuration()) {
  return Boolean(config.available && record && record.status === "VERIFIED" &&
    Number(record.policy_version) === POLICY_VERSION && record.verification_environment === config.mode &&
    record.verification_provider === config.provider && Number(record.aadhaar_verified) === 1 &&
    Number(record.pan_verified) === 1 && record.aadhaar_number_hash && record.pan_number_hash);
}

function dateKey(value) {
  if (typeof value !== "string") return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const indian = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(value);
  if (!iso && !indian) return null;
  const [year, month, day] = iso ? iso.slice(1).map(Number) : [Number(indian[3]), Number(indian[2]), Number(indian[1])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1900 || date > new Date() || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function validateEvidence(result) {
  if (!result?.success) return result?.reasonCode || "PROVIDER_UNAVAILABLE";
  if (!result.aadhaar?.verified || !/^[a-f0-9]{64}$/i.test(result.aadhaar.identityKey || "")) return "MISSING_AADHAAR";
  if (!result.pan?.issued || !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(result.pan.number || "")) return "MISSING_PAN";
  if (typeof result.aadhaar.name !== "string" || result.aadhaar.name.length > 120 || typeof result.pan.name !== "string" || result.pan.name.length > 120 ||
      !compareNames(result.aadhaar.name, result.pan.name).match) return "DOCUMENT_MISMATCH";
  const dob = dateKey(result.aadhaar.dob);
  if (!dob) return "INVALID_EVIDENCE";
  if (result.pan.dob && dateKey(result.pan.dob) !== dob) return "DOCUMENT_MISMATCH";
  return null;
}

module.exports = { POLICY_VERSION, MESSAGES, configuration, keyedHash, isEligible, validateEvidence, dateKey };
