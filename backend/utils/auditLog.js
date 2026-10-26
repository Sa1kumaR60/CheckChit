const dbPool = require("../db");

const recordAuditLog = async (
  db,
  { userId = null, actionType, referenceType = "SYSTEM", referenceId = null, details = {} }
) => {
  const connection = db || dbPool.promise();
  const [result] = await connection.query(
    `
      INSERT INTO audit_logs (
        user_id,
        action_type,
        reference_type,
        reference_id,
        details
      )
      VALUES (?, ?, ?, ?, ?)
    `,
    [
      userId,
      actionType,
      referenceType,
      referenceId,
      JSON.stringify(details),
    ]
  );
  await require('../services/notificationEvents').fromAudit(connection,
    { userId, actionType, referenceType, referenceId, details }, result.insertId);
};

const record = async ({ userId = null, actionType, referenceType = "SYSTEM", referenceId = null, details = {} }) => {
  return recordAuditLog(dbPool.promise(), { userId, actionType, referenceType, referenceId, details });
};

module.exports = {
  recordAuditLog,
  record,
};
