const crypto = require("node:crypto");
const db = require("../db");
const PositionInterchange = require("../services/positionInterchange");

function handleError(res, error) {
  const reference = crypto.randomUUID();
  const busy = ["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(error.code);
  const status = error.status && error.status < 500 ? error.status : busy ? 409 : 500;
  if (status >= 500) {
    console.error("[positionInterchangeController]", { reference, code: error.code, message: error.message });
  }
  return res.status(status).json({
    message:
      status < 500
        ? error.message
        : busy
          ? "Interchange state changed while processing. Please retry."
          : "Unable to process position interchange request. Please retry.",
    ...(error.code && status < 500 ? { code: error.code } : {}),
    ...(status >= 500 ? { reference } : {}),
  });
}

exports.getEligible = async (req, res) => {
  try {
    const result = await PositionInterchange.getEligibleMembers(db.promise(), {
      chitId: req.params.chitId,
      requesterUser: req.user,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.list = async (req, res) => {
  try {
    const requests = await PositionInterchange.listRequests(db.promise(), {
      chitId: req.params.chitId,
      requesterUser: req.user,
    });
    return res.status(200).json({ requests });
  } catch (error) {
    return handleError(res, error);
  }
};

exports.initiate = async (req, res) => {
  try {
    const result = await PositionInterchange.initiateRequest(db.promise(), {
      chitId: req.params.chitId,
      initiatorId: req.user.id,
      body: req.body || {},
    });
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.respond = async (req, res) => {
  try {
    const result = await PositionInterchange.respondToRequest(db.promise(), {
      chitId: req.params.chitId,
      requestId: req.params.requestId,
      memberId: req.user.id,
      body: req.body || {},
    });
    return res.status(200).json(result);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.withdraw = async (req, res) => {
  try {
    const result = await PositionInterchange.withdrawRequest(db.promise(), {
      chitId: req.params.chitId,
      requestId: req.params.requestId,
      memberId: req.user.id,
      body: req.body || {},
    });
    return res.status(200).json(result);
  } catch (error) {
    return handleError(res, error);
  }
};

exports.review = async (req, res) => {
  try {
    const result = await PositionInterchange.reviewRequest(db.promise(), {
      chitId: req.params.chitId,
      requestId: req.params.requestId,
      adminId: req.user.id,
      body: req.body || {},
    });
    return res.status(200).json(result);
  } catch (error) {
    return handleError(res, error);
  }
};
