const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { configuration, isEligible, validateEvidence, keyedHash, dateKey } = require("../services/kyc/kycPolicy");
const MockKycAdapter = require("../services/kyc/MockKycAdapter");
const Factory = require("../services/kyc/KycProviderFactory");
const { verifiedXml, endpoint } = require("../services/kyc/DigiLockerSetuAdapter");
const { compareNames } = require("../utils/nameMatcher");

const simulated = { provider: "MOCK", mode: "SIMULATED", available: true, policyVersion: 2 };
const verified = { status: "VERIFIED", policy_version: 2, verification_environment: "SIMULATED", verification_provider: "MOCK",
  aadhaar_verified: 1, pan_verified: 1, aadhaar_number_hash: "a".repeat(64), pan_number_hash: "b".repeat(64) };
const fixture = scenario => new MockKycAdapter().processCallback({ session: { user_id: 123, mock_identity: "SELF", mock_scenario: scenario } });

test("simulator is available only in development/test and is forbidden in production", () => {
  for (const provider of ["MOCK", "mock", "MoCk"]) {
    assert.equal(configuration({ NODE_ENV: "production", KYC_PROVIDER: provider }).available, false);
  }
  assert.equal(configuration({ NODE_ENV: "staging", KYC_PROVIDER: "MOCK" }).available, false);
  assert.equal(configuration({ NODE_ENV: "test" }).available, true);
  assert.equal(configuration({ NODE_ENV: "production" }).available, false);
  assert.equal(configuration({ NODE_ENV: "test", KYC_PROVIDER: "UNKNOWN" }).available, false);
});

test("live access requires an explicit switch, all endpoints, credentials and a strong pepper", () => {
  const env = { KYC_PROVIDER: "DIGILOCKER_SETU", KYC_LIVE_ENABLED: "true", KYC_HASH_PEPPER: "s".repeat(32) };
  for (const key of ["CLIENT_ID", "CLIENT_SECRET", "REDIRECT_URI", "AUTH_URL", "TOKEN_URL", "USER_URL", "ISSUED_DOCS_URL", "AADHAAR_URL", "XML_URL"]) env[`DIGILOCKER_${key}`] = "configured";
  assert.equal(configuration(env).available, true);
  for (const key of Object.keys(env).filter(key => key !== "KYC_PROVIDER")) {
    const missing = { ...env }; delete missing[key]; assert.equal(configuration(missing).available, false, key);
  }
  assert.equal(configuration({ ...env, KYC_HASH_PEPPER: "weak" }).available, false);
});

test("legacy, partial and simulated records cannot grant live eligibility", () => {
  assert.equal(isEligible(verified, simulated), true);
  for (const patch of [{ policy_version: 0 }, { aadhaar_verified: 0 }, { pan_verified: 0 }, { status: "IN_PROGRESS" },
    { pan_number_hash: null }, { verification_provider: "MANUAL" }]) assert.equal(isEligible({ ...verified, ...patch }, simulated), false);
  assert.equal(isEligible(verified, { ...simulated, mode: "LIVE", provider: "DIGILOCKER_SETU" }), false);
  assert.equal(isEligible(verified, { ...simulated, available: false }), false);
  assert.equal(isEligible(null, simulated), false);
});

test("both coherent identity documents are necessary", async () => {
  assert.equal(validateEvidence(await fixture("SUCCESS")), null);
  for (const reason of ["MISSING_AADHAAR", "MISSING_PAN", "DOCUMENT_MISMATCH", "PROVIDER_UNAVAILABLE"]) {
    assert.equal(validateEvidence(await fixture(reason)), reason);
  }
  const missingDob = await fixture("SUCCESS"); missingDob.aadhaar.dob = "1990";
  assert.equal(validateEvidence(missingDob), "INVALID_EVIDENCE");
  const mismatch = await fixture("SUCCESS"); mismatch.pan.dob = "1991-01-01";
  assert.equal(validateEvidence(mismatch), "DOCUMENT_MISMATCH");
  const placeholder = await fixture("SUCCESS"); placeholder.aadhaar.identityKey = "XXXX-XXXX-1234";
  assert.equal(validateEvidence(placeholder), "MISSING_AADHAAR");
});

test("shared fictional identities support duplicate tests without accepting arbitrary user data", async () => {
  const adapter = new MockKycAdapter();
  const first = await adapter.processCallback({ session: { user_id: 1, mock_identity: "SHARED_A", mock_scenario: "SUCCESS" }, mockName: "Attacker" });
  const second = await adapter.processCallback({ session: { user_id: 2, mock_identity: "SHARED_A", mock_scenario: "SUCCESS" } });
  assert.equal(first.aadhaar.identityKey, second.aadhaar.identityKey);
  assert.equal(first.pan.number, second.pan.number);
  assert.notEqual(first.aadhaar.name, "Attacker");
  assert.equal((await adapter.processCallback({ session: { user_id: 1, mock_identity: "ARBITRARY", mock_scenario: "SUCCESS" } })).success, false);
});

test("identity HMACs are deterministic, peppered and separated by evidence type and environment", () => {
  const env = { KYC_HASH_PEPPER: "a".repeat(32) };
  const value = "ABCPE1234Z";
  const hash = keyedHash("PAN", value, "LIVE", env);
  assert.equal(hash, keyedHash("PAN", value.toLowerCase(), "LIVE", env));
  assert.notEqual(hash, keyedHash("PAN", value, "SIMULATED", env));
  assert.notEqual(hash, keyedHash("AADHAAR_REFERENCE", value, "LIVE", env));
  assert.notEqual(hash, keyedHash("PAN", value, "LIVE", { KYC_HASH_PEPPER: "b".repeat(32) }));
  assert.throws(() => keyedHash("PAN", value, "LIVE", {}));
});

test("document integrity is checked over exact downloaded bytes before XML parsing", () => {
  const secret = "secret";
  const bytes = Buffer.from('<Certificate type="PANCR" number="ABCPE1234Z"/>');
  const response = { data: bytes, headers: { hmac: crypto.createHmac("sha256", secret).update(bytes).digest("base64") } };
  assert.equal(verifiedXml(response, secret).Certificate.type, "PANCR");
  assert.throws(() => verifiedXml({ ...response, data: Buffer.from('<Certificate type="ADHAR"/>') }, secret));
  assert.throws(() => verifiedXml({ data: bytes, headers: {} }, secret));
  for (const xml of ['<!DOCTYPE a [<!ENTITY x "attack">]><a>&x;</a>', '<a><b></a>']) {
    const data = Buffer.from(xml);
    assert.throws(() => verifiedXml({ data, headers: { hmac: crypto.createHmac("sha256", secret).update(data).digest("base64") } }, secret));
  }
});

test("live tokens can only be sent to allowlisted HTTPS endpoints", () => {
  assert.equal(new URL(endpoint("https://api.digitallocker.gov.in/public/oauth2/1/user")).hostname, "api.digitallocker.gov.in");
  for (const url of ["http://api.digitallocker.gov.in/user", "https://attacker.example/user", "https://api.digitallocker.gov.in.attacker.example/user",
    "https://user:password@api.digitallocker.gov.in/user", "https://api.digitallocker.gov.in:444/user"]) assert.throws(() => endpoint(url));
});

test("document matching preserves Unicode and refuses typo/initial ambiguity", () => {
  assert.equal(compareNames("SAI KUMAR", "KUMAR SAI").match, true);
  assert.equal(compareNames("S KUMAR", "SAI KUMAR").match, false);
  assert.equal(compareNames("José Kumar", "Jos Kumar").match, false);
  assert.equal(compareNames("సాయి కుమార్", "సాయి కుమార్").match, true);
  assert.equal(dateKey("31-02-1990"), null);
  assert.equal(dateKey("01/10/1990"), "1990-10-01");
});

test("factory never silently switches an unknown or forbidden provider to a mock", () => {
  const saved = { provider: process.env.KYC_PROVIDER, node: process.env.NODE_ENV };
  try {
    process.env.NODE_ENV = "production"; process.env.KYC_PROVIDER = "mock";
    assert.throws(() => Factory.getProvider("MOCK"));
    process.env.NODE_ENV = "test"; process.env.KYC_PROVIDER = "MOCK";
    assert.equal(Factory.getProvider().getProviderName(), "MOCK");
    assert.throws(() => Factory.getProvider("UNKNOWN"));
  } finally {
    for (const [key, value] of [["KYC_PROVIDER", saved.provider], ["NODE_ENV", saved.node]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
