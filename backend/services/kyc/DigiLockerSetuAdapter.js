const crypto = require("crypto");
const axios = require("axios");
const { XMLParser, XMLValidator } = require("fast-xml-parser");
const IKycAdapter = require("./IKycAdapter");

const HOSTS = new Set(["api.digitallocker.gov.in", "digilocker.meripehchaan.gov.in"]);
function endpoint(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !HOSTS.has(url.hostname) || url.username || url.password || url.port) {
    throw new Error("Only approved HTTPS DigiLocker endpoints are supported");
  }
  return url.toString();
}

function verifiedXml(response, secret) {
  const bytes = Buffer.from(response.data);
  const supplied = String(response.headers.hmac || "");
  const expected = crypto.createHmac("sha256", secret).update(bytes).digest("base64");
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
    throw new Error("Document integrity check failed");
  }
  const xml = bytes.toString("utf8");
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error("Invalid document XML");
  return new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "", removeNSPrefix: true,
    parseAttributeValue: false, parseTagValue: false, processEntities: false }).parse(xml);
}

class DigiLockerSetuAdapter extends IKycAdapter {
  constructor({ http } = {}) {
    super();
    this.http = http || axios.create({ timeout: 10000, maxRedirects: 0, maxContentLength: 2 * 1024 * 1024 });
  }
  getProviderName() { return "DIGILOCKER_SETU"; }

  async initiateVerification({ stateToken, codeVerifier, callbackUrl }) {
    const redirect = new URL(callbackUrl);
    if (redirect.protocol !== "https:") throw new Error("Live DigiLocker requires an HTTPS callback URL");
    const url = new URL(endpoint(process.env.DIGILOCKER_AUTH_URL));
    url.search = new URLSearchParams({ response_type: "code", client_id: process.env.DIGILOCKER_CLIENT_ID,
      redirect_uri: callbackUrl, state: stateToken, scope: process.env.DIGILOCKER_SCOPES || "openid",
      code_challenge: crypto.createHash("sha256").update(codeVerifier).digest("base64url"), code_challenge_method: "S256" }).toString();
    return { redirectUrl: url.toString() };
  }

  async processCallback({ code, session }) {
    const secret = process.env.DIGILOCKER_CLIENT_SECRET;
    const http = this.http;
    try {
      const token = await http.post(endpoint(process.env.DIGILOCKER_TOKEN_URL), new URLSearchParams({
        grant_type: "authorization_code", code, client_id: process.env.DIGILOCKER_CLIENT_ID, client_secret: secret,
        redirect_uri: session.callback_url, code_verifier: session.code_verifier,
      }).toString(), { headers: { "Content-Type": "application/x-www-form-urlencoded" } });
      if (!token.data?.access_token) return { success: false, reasonCode: "INVALID_EVIDENCE" };
      const options = { headers: { Authorization: `Bearer ${token.data.access_token}` } };
      const profile = await http.get(endpoint(process.env.DIGILOCKER_USER_URL), options);
      const account = profile.data;
      const referenceKey = account?.reference_key || token.data.reference_key;
      if (account?.eaadhaar !== "Y" || !/^[a-f0-9]{64}$/i.test(referenceKey || "")) {
        return { success: false, reasonCode: "MISSING_AADHAAR" };
      }
      const aadhaarResponse = await http.get(endpoint(process.env.DIGILOCKER_AADHAAR_URL), { ...options, responseType: "arraybuffer" });
      const aadhaarXml = verifiedXml(aadhaarResponse, secret);
      const uid = aadhaarXml.KycRes?.UidData || aadhaarXml.UidData;
      if (!uid?.Poi?.name || !uid.Poi.dob) return { success: false, reasonCode: "MISSING_AADHAAR" };
      const docs = await http.get(endpoint(process.env.DIGILOCKER_ISSUED_DOCS_URL), options);
      const panDocs = Array.isArray(docs.data?.items) ? docs.data.items.filter(doc =>
        doc.doctype === "PANCR" && doc.issuerid === "in.gov.pan" && typeof doc.uri === "string" &&
        Array.isArray(doc.mime) && doc.mime.includes("application/xml")) : [];
      if (panDocs.length !== 1) return { success: false, reasonCode: "MISSING_PAN" };
      const xmlBase = endpoint(process.env.DIGILOCKER_XML_URL).replace(/\/$/, "");
      const panResponse = await http.get(`${xmlBase}/${encodeURIComponent(panDocs[0].uri)}`, { ...options, responseType: "arraybuffer" });
      const certificate = verifiedXml(panResponse, secret).Certificate;
      if (certificate?.type !== "PANCR" || certificate.status !== "A" ||
          certificate.IssuedBy?.Organization?.name !== "Income Tax Department") {
        return { success: false, reasonCode: "INVALID_EVIDENCE" };
      }
      const number = certificate.CertificateData?.PAN?.num || certificate.number;
      if (certificate.number && number !== certificate.number) return { success: false, reasonCode: "INVALID_EVIDENCE" };
      const uidText = String(uid.uid || "");
      return { success: true,
        aadhaar: { verified: true, identityKey: referenceKey, name: uid.Poi.name, dob: uid.Poi.dob,
          masked: /[0-9]{4}$/.test(uidText) ? `XXXX-XXXX-${uidText.slice(-4)}` : null },
        pan: { issued: true, number, name: certificate.IssuedTo?.Person?.name, dob: certificate.IssuedTo?.Person?.dob },
      };
    } catch (error) {
      const status = error.response?.status;
      return { success: false, reasonCode: status === 403 ? "INVALID_EVIDENCE" :
        status === 404 ? "MISSING_AADHAAR" : error.response || error.code ? "PROVIDER_UNAVAILABLE" : "INVALID_EVIDENCE" };
    }
  }
}

module.exports = DigiLockerSetuAdapter;
module.exports.verifiedXml = verifiedXml;
module.exports.endpoint = endpoint;
