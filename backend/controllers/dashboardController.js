const db = require("../db");
const {
  getAdminDashboardData,
  getMemberDashboardData,
} = require("../repositories/financeSummaryRepo");

const dbPromise = db.promise();

const getAdminDashboard = async (req, res) => {
  try {
    const adminId = req.user?.id;

    if (!adminId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    if (req.user.role !== "ADMIN") {
      return res.status(403).json({ message: "Only admins can view this dashboard" });
    }

    const data = await getAdminDashboardData(dbPromise, adminId);
    return res.status(200).json(data);
  } catch (error) {
    console.error("[dashboardController]", error);
    return res.status(500).json({ message: "Unable to load dashboard data. Please try again." });
  }
};

const getMemberDashboard = async (req, res) => {
  try {
    const memberId = req.user?.id;

    if (!memberId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    if (req.user.role !== "MEMBER") {
      return res.status(403).json({ message: "Only members can view this dashboard" });
    }

    const data = await getMemberDashboardData(dbPromise, memberId);
    return res.status(200).json(data);
  } catch (error) {
    console.error("[dashboardController]", error);
    return res.status(500).json({ message: "Unable to load dashboard data. Please try again." });
  }
};

const getMonthlyReports = async (req, res) => {
  try {
    const adminId = req.user?.id;

    if (!adminId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    if (req.user.role !== "ADMIN") {
      return res.status(403).json({ message: "Only admins can view monthly reports" });
    }

    const [reports] = await dbPromise.query(
      `
        SELECT 
          mr.*,
          c.group_name,
          c.chit_value,
          c.monthly_installment
        FROM monthly_reports mr
        JOIN chits c ON c.chit_id = mr.chit_id
        WHERE c.admin_id = ?
        ORDER BY mr.created_at DESC
      `,
      [adminId]
    );

    return res.status(200).json(reports);
  } catch (error) {
    console.error("[dashboardController]", error);
    return res.status(500).json({ message: "Unable to load dashboard data. Please try again." });
  }
};

module.exports = {
  getAdminDashboard,
  getMemberDashboard,
  getMonthlyReports,
};
