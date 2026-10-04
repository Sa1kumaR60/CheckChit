const { configuration, isEligible } = require("../services/kyc/kycPolicy");

async function assertVerified(connection, userId) {
  const [[record]] = await connection.query("SELECT * FROM user_kyc WHERE user_id = ? FOR UPDATE", [userId]);
  if (!isEligible(record)) {
    const error = new Error("Complete Aadhaar and issued PAN verification through DigiLocker before this action.");
    error.status = 403; error.requiresKyc = true; throw error;
  }
  return record;
}

const requireVerifiedKyc = async (req, res, next) => {
  try {
    const [[record]] = await require("../db").promise().query("SELECT * FROM user_kyc WHERE user_id = ?", [req.user.id]);
    if (!isEligible(record, configuration())) return res.status(403).json({ message: "Complete Aadhaar and issued PAN verification through DigiLocker before this action.", requiresKyc: true, kycRequired: true });
    return next();
  } catch { return res.status(503).json({ message: "Verification eligibility could not be checked. Please try again later." }); }
};

module.exports = { assertVerified, requireVerifiedKyc };
