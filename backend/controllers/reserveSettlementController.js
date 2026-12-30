const db = require('../db');
const { reviewReserveSettlement, closeReserveChit } = require('../utils/cf2Reserve');

const handle = (closing) => async (req, res) => {
  let connection;
  try {
    connection = await db.promise().getConnection();
    await connection.beginTransaction();
    const [[chit]] = await connection.query('SELECT * FROM chits WHERE chit_id = ? FOR UPDATE', [req.params.chitId]);
    if (!chit) throw Object.assign(new Error('Chit not found.'), { status: 404 });
    if (req.user?.role !== 'ADMIN' || Number(chit.admin_id) !== Number(req.user.id)) throw Object.assign(new Error('You do not manage this chit group.'), { status: 403 });
    if (closing && req.body.reviewed !== true) throw Object.assign(new Error('Review all transactions before confirming settlement.'), { status: 400 });
    const result = closing ? await closeReserveChit(connection, chit, req.body.review_token) : await reviewReserveSettlement(connection, chit);
    await connection.commit();
    res.json(result);
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'This group has already been settled.' });
    }
    const status = error.status && error.status < 500 ? error.status : 500;
    if (status >= 500) console.error('[reserveSettlementController]', error);
    res.status(status).json({ message: status < 500 ? error.message : 'Unable to process reserve settlement.' });
  } finally { connection?.release(); }
};

module.exports = { reviewSettlement: handle(false), confirmSettlement: handle(true) };
