const crypto = require("crypto");
const IKycAdapter = require("./IKycAdapter");

const SCENARIOS = new Set(["SUCCESS", "MISSING_AADHAAR", "MISSING_PAN", "DOCUMENT_MISMATCH", "PROVIDER_UNAVAILABLE"]);
const IDENTITIES = new Set(["SELF", "SHARED_A", "SHARED_B"]);

class MockKycAdapter extends IKycAdapter {
  getProviderName() { return "MOCK"; }

  async initiateVerification({ frontendUrl, stateToken }) {
    return { redirectUrl: `${frontendUrl}/kyc/simulator?state=${encodeURIComponent(stateToken)}` };
  }

  async processCallback({ session }) {
    if (!SCENARIOS.has(session.mock_scenario) || !IDENTITIES.has(session.mock_identity)) {
      return { success: false, reasonCode: "INVALID_EVIDENCE" };
    }
    if (session.mock_scenario === "PROVIDER_UNAVAILABLE") return { success: false, reasonCode: "PROVIDER_UNAVAILABLE" };
    const key = session.mock_identity === "SELF" ? `SELF-${session.user_id}` : session.mock_identity;
    const digest = crypto.createHash("sha256").update(`fictional-identity:${key}`).digest("hex");
    const letters = [...digest.slice(0, 5)].map(ch => String.fromCharCode(65 + parseInt(ch, 16))).join("");
    const number = String(parseInt(digest.slice(5, 9), 16) % 10000).padStart(4, "0");
    const name = `TEST PERSON ${key.replace(/[^A-Z0-9]/g, " ")}`;
    return {
      success: true,
      aadhaar: { verified: session.mock_scenario !== "MISSING_AADHAAR", identityKey: digest, name, dob: "1990-01-01", masked: `XXXX-XXXX-${number}` },
      pan: { issued: session.mock_scenario !== "MISSING_PAN", number: `${letters}${number}Z`, name: session.mock_scenario === "DOCUMENT_MISMATCH" ? "DIFFERENT TEST PERSON" : name, dob: "1990-01-01" },
    };
  }
}

module.exports = MockKycAdapter;
module.exports.SCENARIOS = SCENARIOS;
module.exports.IDENTITIES = IDENTITIES;
