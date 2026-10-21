const crypto = require("crypto");

const ALGORITHM = "aes-256-gcm";
// Resolve lazily so unrelated routes remain available when settlement storage is disabled.
function settlementKey() {
  const value = process.env.SETTLEMENT_ENCRYPTION_KEY;
  if (!value || Buffer.byteLength(value, "utf8") !== 32) {
    throw new Error("SETTLEMENT_ENCRYPTION_KEY must be configured with exactly 32 UTF-8 bytes");
  }
  return Buffer.from(value, "utf8");
}

function encryptText(plainText) {
  if (!plainText) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, settlementKey(), iv);
  
  let encrypted = cipher.update(String(plainText), "utf8", "hex");
  encrypted += cipher.final("hex");
  const authTag = cipher.getAuthTag().toString("hex");

  // Format: iv:authTag:encryptedHex
  return `${iv.toString("hex")}:${authTag}:${encrypted}`;
}

function decryptText(encryptedPayload) {
  if (!encryptedPayload) return null;
  const parts = encryptedPayload.split(":");
  if (parts.length !== 3) return null;

  const [ivHex, authTagHex, encryptedHex] = parts;
  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const decipher = crypto.createDecipheriv(ALGORITHM, settlementKey(), iv);
  
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(encryptedHex, "hex", "utf8");
  decrypted += decipher.final("utf8");

  return decrypted;
}

function maskAccountNumber(accountNo) {
  if (!accountNo) return "";
  const str = String(accountNo).trim();
  if (str.length <= 4) return "****" + str;
  const visible = str.slice(-4);
  const maskedLength = str.length - 4;
  return "X".repeat(Math.max(4, maskedLength)) + visible;
}

module.exports = {
  encryptText,
  decryptText,
  maskAccountNumber,
};
