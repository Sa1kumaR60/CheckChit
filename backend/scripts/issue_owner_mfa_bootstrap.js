// Offline host CLI to mint a controlled, single-use, hashed MFA bootstrap enrollment token
// for a Platform Owner account that does not yet have active MFA.
const path = require('node:path');
const { issueOwnerBootstrapToken } = require('../services/platform/mfaService');

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const db = require('../db');
  issueOwnerBootstrapToken(db.promise(), {
    email: process.env.PLATFORM_OWNER_EMAIL,
    reason: process.env.PLATFORM_MFA_BOOTSTRAP_REASON,
    expiresMinutes: process.env.PLATFORM_MFA_BOOTSTRAP_MINUTES,
  })
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error('Owner MFA bootstrap issuance failed:', error.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { issueOwnerBootstrapToken };
