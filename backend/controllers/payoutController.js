const db = require("../db");
const DividendLedger = require("../services/dividendLedger");
const PayoutDisbursements = require("../services/payoutDisbursements");
const GroupLedger = require("../services/groupLedger");
const OrganizerAdvances = require("../services/organizerAdvances");
const InterGroupTransfers = require("../services/interGroupTransfers");
const GroupReconciliation = require("../services/groupReconciliation");
const TreasuryConversions = require("../services/treasuryConversions");

const dbPool = db.promise();

const handlePayoutError = (res, error) => {
  if (error?.status && error.status >= 400 && error.status < 500) {
    return res.status(error.status).json({
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
    });
  }
  console.error("[payoutController]", error);
  return res.status(500).json({ message: "Unable to process payout request. Please try again." });
};

exports.getChitDividends = async (req, res) => {
  try {
    const result = await DividendLedger.listChitDividends(dbPool, {
      chitId: req.params.chitId,
      requesterUser: req.user,
      auctionId: req.query.auctionId,
      memberId: req.query.memberId,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.listChitPayouts = async (req, res) => {
  try {
    const result = await PayoutDisbursements.listChitPayouts(dbPool, {
      chitId: req.params.chitId,
      requesterUser: req.user,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.getPayoutReceipt = async (req, res) => {
  try {
    const result = await PayoutDisbursements.getPayoutReceipt(dbPool, {
      requesterUser: req.user,
      disbursementId: req.params.disbursementId,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.proposeMethodChange = async (req, res) => {
  try {
    const result = await PayoutDisbursements.proposeMethodChange(dbPool, {
      adminId: req.user.id,
      body: req.body,
    });
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.respondMethodChange = async (req, res) => {
  try {
    const result = await PayoutDisbursements.respondMethodChange(dbPool, {
      memberId: req.user.id,
      changeRequestId: req.params.changeRequestId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.withdrawMethodChange = async (req, res) => {
  try {
    const result = await PayoutDisbursements.withdrawMethodChange(dbPool, {
      memberId: req.user.id,
      changeRequestId: req.params.changeRequestId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.cancelMethodChange = async (req, res) => {
  try {
    const result = await PayoutDisbursements.cancelMethodChange(dbPool, {
      adminId: req.user.id,
      changeRequestId: req.params.changeRequestId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.listMethodChanges = async (req, res) => {
  try {
    const result = await PayoutDisbursements.listMethodChanges(dbPool, {
      requesterUser: req.user,
      chitId: req.query.chitId,
      sourceType: req.query.sourceType,
      sourceId: req.query.sourceId,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.disburse = async (req, res) => {
  try {
    const result = await PayoutDisbursements.recordDisbursement(dbPool, {
      adminId: req.user.id,
      body: req.body,
    });
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.markDebited = async (req, res) => {
  try {
    const result = await PayoutDisbursements.markDebited(dbPool, {
      adminId: req.user.id,
      disbursementId: req.params.disbursementId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.markFailedAfterDebit = async (req, res) => {
  try {
    const result = await PayoutDisbursements.markFailedAfterDebit(dbPool, {
      adminId: req.user.id,
      disbursementId: req.params.disbursementId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.confirmDisbursement = async (req, res) => {
  try {
    const result = await PayoutDisbursements.confirmDisbursement(dbPool, {
      adminId: req.user.id,
      disbursementId: req.params.disbursementId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.acknowledgeCashDisbursement = async (req, res) => {
  try {
    const result = await PayoutDisbursements.acknowledgeCashDisbursement(dbPool, {
      memberId: req.user.id,
      disbursementId: req.params.disbursementId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.disputeDisbursement = async (req, res) => {
  try {
    const result = await PayoutDisbursements.disputeDisbursement(dbPool, {
      memberId: req.user.id,
      disbursementId: req.params.disbursementId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.remindCashAcknowledgement = async (req, res) => {
  try {
    const result = await PayoutDisbursements.remindCashAcknowledgement(dbPool, {
      adminId: req.user.id,
      disbursementId: req.params.disbursementId,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.cancelDisbursement = async (req, res) => {
  try {
    const result = await PayoutDisbursements.terminatePreCustodyDisbursement(dbPool, {
      adminId: req.user.id,
      disbursementId: req.params.disbursementId,
      targetStatus: "CANCELLED",
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.rejectDisbursement = async (req, res) => {
  try {
    const result = await PayoutDisbursements.terminatePreCustodyDisbursement(dbPool, {
      adminId: req.user.id,
      disbursementId: req.params.disbursementId,
      targetStatus: "REJECTED",
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.reverseDisbursement = async (req, res) => {
  try {
    const result = await PayoutDisbursements.reverseDisbursement(dbPool, {
      adminId: req.user.id,
      disbursementId: req.params.disbursementId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.recordRecovery = async (req, res) => {
  try {
    const result = await PayoutDisbursements.recordRecovery(dbPool, {
      adminId: req.user.id,
      disbursementId: req.params.disbursementId,
      body: req.body,
    });
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.verifyRecovery = async (req, res) => {
  try {
    const result = await PayoutDisbursements.verifyRecovery(dbPool, {
      adminId: req.user.id,
      recoveryId: req.params.recoveryId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.rejectRecovery = async (req, res) => {
  try {
    const result = await PayoutDisbursements.rejectRecovery(dbPool, {
      adminId: req.user.id,
      recoveryId: req.params.recoveryId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.listGroupLedger = async (req, res) => {
  try {
    const result = await GroupLedger.listGroupLedger(dbPool, {
      chitId: req.params.chitId,
      requesterUser: req.user,
      channel: req.query.channel || null,
      limit: req.query.limit || 200,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.listAdvances = async (req, res) => {
  try {
    const result = await OrganizerAdvances.listChitAdvances(dbPool, {
      chitId: req.params.chitId,
      requesterUser: req.user,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.authorizeAdvance = async (req, res) => {
  try {
    const result = await OrganizerAdvances.authorizeAdvance(dbPool, {
      adminId: req.user.id,
      chitId: req.params.chitId,
      body: req.body,
    });
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.submitAdvanceFunding = async (req, res) => {
  try {
    const result = await OrganizerAdvances.submitAdvanceFunding(dbPool, {
      adminId: req.user.id,
      advanceId: req.params.advanceId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.verifyAdvanceFunding = async (req, res) => {
  try {
    const result = await OrganizerAdvances.verifyAdvanceFunding(dbPool, {
      verifierUser: req.user,
      advanceId: req.params.advanceId,
      body: req.body,
      allowTrustedExternalVerifier: false,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.rejectAdvanceFunding = async (req, res) => {
  try {
    const result = await OrganizerAdvances.rejectAdvanceFunding(dbPool, {
      verifierUser: req.user,
      advanceId: req.params.advanceId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.cancelAdvance = async (req, res) => {
  try {
    const result = await OrganizerAdvances.cancelAdvance(dbPool, {
      adminId: req.user.id,
      advanceId: req.params.advanceId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.reverseAdvance = async (req, res) => {
  try {
    const result = await OrganizerAdvances.reverseUnconsumedAdvance(dbPool, {
      adminId: req.user.id,
      advanceId: req.params.advanceId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.listInterGroupTransfers = async (req, res) => {
  try {
    const transfers = await InterGroupTransfers.listTransfers(dbPool, {
      adminId: req.user.id,
      chitId: req.query.chitId || null,
    });
    return res.status(200).json({ transfers });
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.createInterGroupTransfer = async (req, res) => {
  try {
    const result = await InterGroupTransfers.createTransfer(dbPool, {
      adminId: req.user.id,
      body: req.body,
    });
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.completeInterGroupTransfer = async (req, res) => {
  try {
    const result = await InterGroupTransfers.completeTransfer(dbPool, {
      adminId: req.user.id,
      transferId: req.params.transferId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.disputeInterGroupTransfer = async (req, res) => {
  try {
    const result = await InterGroupTransfers.disputeTransfer(dbPool, {
      adminId: req.user.id,
      transferId: req.params.transferId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.reverseInterGroupTransfer = async (req, res) => {
  try {
    const result = await InterGroupTransfers.reverseTransfer(dbPool, {
      adminId: req.user.id,
      transferId: req.params.transferId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.listReconciliations = async (req, res) => {
  try {
    const reconciliations = await GroupReconciliation.listReconciliations(dbPool, {
      adminId: req.user.id,
      chitId: req.params.chitId,
    });
    return res.status(200).json({ reconciliations });
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.runReconciliation = async (req, res) => {
  try {
    const result = await GroupReconciliation.runGroupReconciliation(dbPool, {
      adminId: req.user.id,
      chitId: req.params.chitId,
      body: req.body,
    });
    return res.status(201).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};


exports.listTreasuryConversions = async (req, res) => {
  try {
    const conversions = await TreasuryConversions.listConversions(dbPool, {
      chitId: req.params.chitId,
      requesterUser: req.user,
    });
    return res.status(200).json({ conversions });
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.initiateTreasuryConversion = async (req, res) => {
  try {
    const result = await TreasuryConversions.initiateConversion(dbPool, {
      adminId: req.user.id,
      chitId: req.params.chitId,
      body: req.body,
    });
    return res.status(result.idempotent ? 200 : 201).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.verifyTreasuryConversion = async (req, res) => {
  try {
    const result = await TreasuryConversions.verifyConversion(dbPool, {
      verifierUser: req.user,
      conversionId: req.params.conversionId,
      body: req.body,
      allowTrustedExternalVerifier: false,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.rejectTreasuryConversion = async (req, res) => {
  try {
    const result = await TreasuryConversions.rejectConversion(dbPool, {
      verifierUser: req.user,
      conversionId: req.params.conversionId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.disputeTreasuryConversion = async (req, res) => {
  try {
    const result = await TreasuryConversions.disputeConversion(dbPool, {
      adminId: req.user.id,
      conversionId: req.params.conversionId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};

exports.reverseTreasuryConversion = async (req, res) => {
  try {
    const result = await TreasuryConversions.reverseConversion(dbPool, {
      adminId: req.user.id,
      conversionId: req.params.conversionId,
      body: req.body,
    });
    return res.status(200).json(result);
  } catch (error) {
    return handlePayoutError(res, error);
  }
};
