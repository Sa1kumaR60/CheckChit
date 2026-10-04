const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const Adapter = require("../services/kyc/DigiLockerSetuAdapter");
const { validateEvidence } = require("../services/kyc/kycPolicy");

async function scenario(options = {}) {
  const saved = {};
  const settings = { DIGILOCKER_CLIENT_SECRET: "test-client-secret", DIGILOCKER_CLIENT_ID: "test-client",
    DIGILOCKER_AUTH_URL: "https://api.digitallocker.gov.in/public/oauth2/1/authorize",
    DIGILOCKER_TOKEN_URL: "https://api.digitallocker.gov.in/public/oauth2/1/token",
    DIGILOCKER_USER_URL: "https://api.digitallocker.gov.in/public/oauth2/1/user",
    DIGILOCKER_ISSUED_DOCS_URL: "https://api.digitallocker.gov.in/public/oauth2/1/files/issued",
    DIGILOCKER_AADHAAR_URL: "https://api.digitallocker.gov.in/public/oauth2/2/xml/eaadhaar",
    DIGILOCKER_XML_URL: "https://api.digitallocker.gov.in/public/oauth2/1/xml" };
  for (const [key, value] of Object.entries(settings)) { saved[key] = process.env[key]; process.env[key] = value; }
  const aadhaar = '<KycRes><UidData uid="xxxxxxxx1234"><Poi name="TEST PERSON" dob="01-01-1990"/></UidData></KycRes>';
  const pan = `<Certificate type="PANCR" status="${options.panStatus || "A"}" number="ABCDE1234Z"><IssuedBy><Organization name="Income Tax Department"/></IssuedBy><IssuedTo><Person name="${options.panName || "TEST PERSON"}" dob="01-01-1990"/></IssuedTo><CertificateData><PAN num="ABCDE1234Z"/></CertificateData></Certificate>`;
  const signed = xml => ({ data: Buffer.from(xml), headers: { hmac: options.badHmac ? "invalid" : crypto.createHmac("sha256", settings.DIGILOCKER_CLIENT_SECRET).update(xml).digest("base64") } });
  const requests = [];
  const http = {
    post: async (url, body) => {
      requests.push({ url, body });
      if (options.failure) throw Object.assign(new Error("test provider failure"), { code: "ETIMEDOUT" });
      return { data: { access_token: "server-only-token" } };
    },
    get: async (url, config) => {
      requests.push({ url, config });
      assert.equal(config.headers.Authorization, "Bearer server-only-token");
      if (url === settings.DIGILOCKER_USER_URL) return { data: { eaadhaar: "Y", reference_key: options.missingKey ? null : "a".repeat(64) } };
      if (url === settings.DIGILOCKER_AADHAAR_URL) return signed(aadhaar);
      if (url === settings.DIGILOCKER_ISSUED_DOCS_URL) return { data: { items: options.missingPan ? [] : [
        { doctype: "PANCR", issuerid: options.fakeIssuer ? "self.uploaded" : "in.gov.pan", uri: "in.gov.pan-PANCR-TEST", mime: ["application/xml"] },
      ] } };
      return signed(pan);
    },
  };
  try {
    const adapter = new Adapter({ http });
    const verifier = "v".repeat(64);
    const callback = "https://example.com/kyc/callback";
    const auth = await adapter.initiateVerification({ stateToken: "s".repeat(64), codeVerifier: verifier, callbackUrl: callback });
    const authUrl = new URL(auth.redirectUrl);
    assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authUrl.searchParams.get("code_challenge"), crypto.createHash("sha256").update(verifier).digest("base64url"));
    const result = await adapter.processCallback({ code: "one-use-code", session: { callback_url: callback, code_verifier: verifier } });
    return { result, requests };
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}

test("adapter exchanges PKCE code on the server and validates both issued identity documents", async () => {
  const { result, requests } = await scenario();
  assert.equal(validateEvidence(result), null);
  assert.equal(result.aadhaar.masked, "XXXX-XXXX-1234");
  assert.equal(result.pan.number, "ABCDE1234Z");
  assert.ok(!JSON.stringify(result).includes("server-only-token"));
  const form = new URLSearchParams(requests[0].body);
  assert.equal(form.get("code_verifier"), "v".repeat(64));
  assert.equal(form.get("redirect_uri"), "https://example.com/kyc/callback");
});
test("provider login alone, missing documents, uploads and invalid integrity cannot verify", async () => {
  for (const [options, reason] of [[{ missingKey: true }, "MISSING_AADHAAR"], [{ missingPan: true }, "MISSING_PAN"],
    [{ fakeIssuer: true }, "MISSING_PAN"], [{ badHmac: true }, "INVALID_EVIDENCE"], [{ panStatus: "R" }, "INVALID_EVIDENCE"],
    [{ failure: true }, "PROVIDER_UNAVAILABLE"], [{ panName: "ANOTHER PERSON" }, "DOCUMENT_MISMATCH"]]) {
    assert.equal(validateEvidence((await scenario(options)).result), reason);
  }
});
