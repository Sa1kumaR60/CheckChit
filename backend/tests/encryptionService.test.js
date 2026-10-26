const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { encryptText, decryptText } = require("../services/encryptionService");

test("settlement encryption requires a configured 32-byte key and authenticates ciphertext", () => {
  const previous = process.env.SETTLEMENT_ENCRYPTION_KEY;
  try {
    delete process.env.SETTLEMENT_ENCRYPTION_KEY;
    assert.throws(() => encryptText("fictional-account"), /must be configured/);

    for (const value of ["", "short", "x".repeat(33), "é".repeat(32)]) {
      process.env.SETTLEMENT_ENCRYPTION_KEY = value;
      assert.throws(() => encryptText("fictional-account"), /exactly 32 UTF-8 bytes/);
    }

    process.env.SETTLEMENT_ENCRYPTION_KEY = crypto.randomBytes(16).toString("hex");
    const encrypted = encryptText("fictional-account");
    assert.equal(decryptText(encrypted), "fictional-account");
    assert.notEqual(encryptText("fictional-account"), encrypted);

    const parts = encrypted.split(":");
    const ciphertext = Buffer.from(parts[2], "hex");
    ciphertext[0] ^= 1;
    parts[2] = ciphertext.toString("hex");
    assert.throws(() => decryptText(parts.join(":")));

    process.env.SETTLEMENT_ENCRYPTION_KEY = crypto.randomBytes(16).toString("hex");
    assert.throws(() => decryptText(encrypted));
    delete process.env.SETTLEMENT_ENCRYPTION_KEY;
    assert.throws(() => decryptText(encrypted), /must be configured/);
  } finally {
    if (previous === undefined) delete process.env.SETTLEMENT_ENCRYPTION_KEY;
    else process.env.SETTLEMENT_ENCRYPTION_KEY = previous;
  }
});
