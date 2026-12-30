const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const db = require("../db");
const { transact, hash } = require("../services/communicationPolicy");
const { notify } = require("../services/notificationEvents");
const { deliverBatch } = require("../services/deliveryWorker");
const { deliveryEligibility } = require("../services/deliveryEligibility");

test("wallet-free notification workers preserve idempotency, delivery states, receipts and eligibility", async () => {
  assert.match(process.env.DB_NAME || "", /^chit_test_/, "Use the isolated MySQL runner.");
  const c = db.promise();
  const key = crypto.randomUUID();
  try {
    const [u] = await c.query(
      "INSERT INTO users (name,phone,email,password_hash,role,is_phone_verified) VALUES ('Worker test',?,?,'test','MEMBER',1)",
      [key.slice(0, 18), `${key}@example.invalid`]
    );
    const userId = u.insertId;

    const push = (eventKey) =>
      transact((conn) =>
        notify(conn, {
          userId,
          type: "SECURITY_ALERT",
          key: eventKey,
          payload: { detail: "Test" },
          sms: true,
          critical: true,
        })
      );

    await push("idempotent-notice");
    await push("idempotent-notice");
    const [[notifCount]] = await c.query(
      "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND event_key = ?",
      [userId, "idempotent-notice"]
    );
    assert.equal(Number(notifCount.n), 1);

    await deliverBatch(null);
    const state = async (eventKey) =>
      (
        await c.query(
          "SELECT d.* FROM notification_deliveries d JOIN notifications n USING(notification_id) WHERE n.event_key = ?",
          [eventKey]
        )
      )[0][0];
    assert.equal((await state("idempotent-notice")).status, "UNAVAILABLE");

    await push("accepted-test");
    await deliverBatch({ send: async () => ({ reference: "accepted-sms", status: "ACCEPTED" }) });
    assert.equal((await state("accepted-test")).status, "ACCEPTED");

    await push("uncertain-test");
    await deliverBatch({
      send: async () => {
        throw new Error("Timeout");
      },
    });
    assert.equal((await state("uncertain-test")).failure_code, "DELIVERY_UNKNOWN");

    const receipt = {
      deliveryId: (await state("uncertain-test")).delivery_id,
      reference: "late-confirmation",
      status: "DELIVERED",
    };
    await transact((conn) => require("../services/smsReceipts").applySmsReceipt(conn, receipt));
    await transact((conn) => require("../services/smsReceipts").applySmsReceipt(conn, receipt));
    assert.equal((await state("uncertain-test")).status, "DELIVERED");
    await assert.rejects(() =>
      transact((conn) =>
        require("../services/smsReceipts").applySmsReceipt(conn, { ...receipt, reference: "unrelated-reference" })
      )
    );

    const row = {
      phone: "9999999999",
      contact_hash: hash("9999999999"),
      is_phone_verified: 1,
      account_status: "ACTIVE",
      routine_sms: 1,
      type: "SECURITY_ALERT",
      critical: 0,
    };
    assert.equal(await deliveryEligibility(c, row, new Date("2026-10-08T18:00:00Z")), "QUIET_HOURS");
    assert.equal(await deliveryEligibility(c, { ...row, critical: 1 }, new Date("2026-10-08T18:00:00Z")), null);
    assert.equal(await deliveryEligibility(c, { ...row, phone: "8888888888", critical: 1 }), "CONTACT_CHANGED");
  } finally {
    await db.promise().end();
  }
});
