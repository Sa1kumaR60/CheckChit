require("dotenv").config();

const db = require("../db");
const { COUNTED_MEMBER_STATUSES, upsertMonthlyPool } = require("../utils/monthlyPools");
const { recordAuditLog } = require("../utils/auditLog");
const { syncFixedChitSettlement } = require("../utils/fixedChitSettlement");

const dbPromise = db.promise();

const placeholders = (values) => values.map(() => "?").join(", ");

const closeCompletedFixedChits = async (connection) => {
  const [candidates] = await connection.query(
    `
      SELECT
        c.*,
        COUNT(DISTINCT cm.member_id) AS joined_member_count,
        COUNT(DISTINCT CASE
          WHEN p.installment_number BETWEEN 1 AND c.duration_months
           AND p.payment_status IN ('PAID_ON_TIME', 'LATE_PAYMENT')
          THEN CONCAT(p.member_id, ':', p.installment_number)
        END) AS valid_paid_installment_count
      FROM chits c
      JOIN chit_members cm
        ON cm.chit_id = c.chit_id
       AND cm.status IN (${placeholders(COUNTED_MEMBER_STATUSES)})
      LEFT JOIN payments p
        ON p.chit_id = c.chit_id
       AND p.member_id = cm.member_id
      WHERE c.type = 'FIXED'
        AND c.status NOT IN ('COMPLETED', 'CLOSED')
      GROUP BY c.chit_id
      HAVING joined_member_count = c.total_members
         AND valid_paid_installment_count >= (c.total_members * c.duration_months)
    `,
    COUNTED_MEMBER_STATUSES
  );

  for (const chit of candidates) {
    chit.status = await syncFixedChitSettlement(connection, chit);
  }

  return candidates;
};

const main = async () => {
  const connection = await dbPromise.getConnection();

  try {
    await connection.beginTransaction();

    const [invalidPayments] = await connection.query(
      `
        SELECT
          p.*,
          c.group_name,
          c.duration_months,
          w.wallet_id
        FROM payments p
        JOIN chits c ON c.chit_id = p.chit_id
        JOIN wallets w ON w.user_id = p.member_id
        WHERE p.installment_number < 1
           OR p.installment_number > c.duration_months
        FOR UPDATE
      `
    );

    const affectedChitIds = new Set(invalidPayments.map((payment) => Number(payment.chit_id)));

    for (const payment of invalidPayments) {
      const refundAmount = Number(payment.amount_paid || 0);

      if (refundAmount > 0) {
        await connection.query("UPDATE wallets SET balance = balance + ? WHERE wallet_id = ?", [
          refundAmount,
          payment.wallet_id,
        ]);
        await connection.query(
          `
            INSERT INTO transactions (
              wallet_id,
              amount,
              type,
              reference_id,
              reference_type,
              description
            )
            VALUES (?, ?, 'REFUND', ?, 'CHIT', ?)
          `,
          [
            payment.wallet_id,
            refundAmount,
            payment.chit_id,
            `Refund for invalid installment ${payment.installment_number} in chit ${payment.chit_id}`,
          ]
        );
      }

      await connection.query(
        "DELETE FROM penalties WHERE payment_id = ? OR (chit_id = ? AND member_id = ? AND installment_number = ?)",
        [payment.payment_id, payment.chit_id, payment.member_id, payment.installment_number]
      );
      await connection.query("DELETE FROM transactions WHERE reference_type = 'PAYMENT' AND reference_id = ?", [
        payment.payment_id,
      ]);
      await connection.query("DELETE FROM payments WHERE payment_id = ?", [payment.payment_id]);
      await recordAuditLog(connection, {
        userId: payment.member_id,
        actionType: "INVALID_PAYMENT_REPAIRED",
        referenceType: "CHIT",
        referenceId: payment.chit_id,
        details: {
          payment_id: payment.payment_id,
          group_name: payment.group_name,
          invalid_installment_number: payment.installment_number,
          duration_months: payment.duration_months,
          refunded_amount: refundAmount,
        },
      });
    }

    await connection.query(
      `
        DELETE mp
        FROM monthly_pools mp
        JOIN chits c ON c.chit_id = mp.chit_id
        WHERE mp.installment_number < 1
           OR mp.installment_number > c.duration_months
      `
    );

    for (const chitId of affectedChitIds) {
      const [[chit]] = await connection.query("SELECT * FROM chits WHERE chit_id = ?", [chitId]);
      if (!chit) continue;

      const [installments] = await connection.query(
        `
          SELECT DISTINCT installment_number
          FROM payments
          WHERE chit_id = ?
            AND installment_number BETWEEN 1 AND ?
          ORDER BY installment_number ASC
        `,
        [chitId, chit.duration_months]
      );

      for (const row of installments) {
        await upsertMonthlyPool(connection, chit, row.installment_number);
      }
    }

    const completedChits = await closeCompletedFixedChits(connection);

    await connection.commit();

    console.log(
      JSON.stringify(
        {
          invalidPaymentsRepaired: invalidPayments.length,
          settledFixedChits: completedChits.map((chit) => ({
            chit_id: chit.chit_id,
            group_name: chit.group_name,
            status: chit.status,
          })),
        },
        null,
        2
      )
    );
  } catch (error) {
    await connection.rollback();
    console.error(error);
    process.exitCode = 1;
  } finally {
    connection.release();
    db.end();
  }
};

main();
