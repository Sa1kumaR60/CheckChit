const db = require("../db").promise();
const { isEligible, configuration } = require("../services/kyc/kycPolicy");

exports.getMemberVerificationStatus = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const phone = typeof req.query.phone === "string" ? req.query.phone.trim() : "";
  if (!/^[+0-9]{10,15}$/.test(phone)) return res.status(400).json({ message: "Enter the member's registered phone number." });
  try {
    // Exact lookup, never an enumerable directory or document-review queue.
    const [[user]] = await db.query("SELECT user_id, name FROM users WHERE phone = ? AND role = 'MEMBER' AND account_status = 'ACTIVE'", [phone]);
    if (!user) return res.status(404).json({ message: "No active member account found. The member must register and verify first." });
    const [[kyc]] = await db.query("SELECT * FROM user_kyc WHERE user_id = ?", [user.user_id]);
    return res.json({ member: { userId: user.user_id, name: user.name, verified: isEligible(kyc),
      simulated: configuration().mode === "SIMULATED" } });
  } catch { return res.status(503).json({ message: "Unable to check member verification status." }); }
};
