const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PRIVATE_KYC_DIR = path.join(__dirname, "../storage/private_kyc_docs");
if (!fs.existsSync(PRIVATE_KYC_DIR)) fs.mkdirSync(PRIVATE_KYC_DIR, { recursive: true });

/**
 * KYC Private Document Storage (Preserved 100% isolated)
 */
function savePrivateKycDocument(buffer, originalName) {
  const ext = path.extname(originalName).toLowerCase() || ".pdf";
  const validExts = [".pdf", ".jpg", ".jpeg", ".png"];
  if (!validExts.includes(ext)) {
    throw new Error("Invalid document format. Allowed: PDF, JPG, PNG.");
  }
  const filename = `kyc-doc-${crypto.randomBytes(16).toString("hex")}${ext}`;
  const filePath = path.join(PRIVATE_KYC_DIR, filename);
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

module.exports = { savePrivateKycDocument, PRIVATE_KYC_DIR };
