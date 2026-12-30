import api from "./client";
import { confirmSensitiveAction } from "../utils/actionConfirmation";

const withConfirmation = async () => ({
  headers: { "X-Action-Confirmation": await confirmSensitiveAction() },
});

export const getChitPayouts = async (chitId) =>
  (await api.get(`/payouts/chits/${chitId}`)).data;

export const getPayoutReceipt = async (disbursementId) =>
  (await api.get(`/payouts/receipts/${disbursementId}`)).data;

export const listMethodChanges = async (params = {}) =>
  (await api.get("/payouts/method-changes", { params })).data;

export const proposeMethodChange = async (payload) =>
  (await api.post("/payouts/method-changes/propose", payload, await withConfirmation())).data;

export const respondMethodChange = async (changeRequestId, payload) =>
  (await api.post(`/payouts/method-changes/${changeRequestId}/respond`, payload, await withConfirmation())).data;

export const withdrawMethodChange = async (changeRequestId, payload = {}) =>
  (await api.post(`/payouts/method-changes/${changeRequestId}/withdraw`, payload, await withConfirmation())).data;

export const cancelMethodChange = async (changeRequestId, payload = {}) =>
  (await api.post(`/payouts/method-changes/${changeRequestId}/cancel`, payload)).data;

export const recordDisbursement = async (payload) =>
  (await api.post("/payouts/disburse", payload, await withConfirmation())).data;

export const markDisbursementDebited = async (disbursementId, payload = {}) =>
  (await api.post(`/payouts/disbursements/${disbursementId}/mark-debited`, payload, await withConfirmation())).data;

export const markDisbursementFailedAfterDebit = async (disbursementId, payload) =>
  (await api.post(`/payouts/disbursements/${disbursementId}/mark-failed-after-debit`, payload, await withConfirmation())).data;

export const confirmDisbursement = async (disbursementId, payload = {}) =>
  (await api.post(`/payouts/disbursements/${disbursementId}/confirm`, payload)).data;

export const acknowledgeCashDisbursement = async (disbursementId, payload = {}) =>
  (await api.post(`/payouts/disbursements/${disbursementId}/acknowledge`, payload)).data;

export const disputeDisbursement = async (disbursementId, payload) =>
  (await api.post(`/payouts/disbursements/${disbursementId}/dispute`, payload)).data;

export const cancelDisbursement = async (disbursementId, payload) =>
  (await api.post(`/payouts/disbursements/${disbursementId}/cancel`, payload)).data;

export const rejectDisbursement = async (disbursementId, payload) =>
  (await api.post(`/payouts/disbursements/${disbursementId}/reject`, payload)).data;

export const reverseDisbursement = async (disbursementId, payload) =>
  (await api.post(`/payouts/disbursements/${disbursementId}/reverse`, payload, await withConfirmation())).data;

export const recordRecovery = async (disbursementId, payload) =>
  (await api.post(`/payouts/disbursements/${disbursementId}/recover`, payload, await withConfirmation())).data;

export const verifyRecovery = async (recoveryId, payload = {}) =>
  (await api.post(`/payouts/recoveries/${recoveryId}/verify`, payload, await withConfirmation())).data;

export const rejectRecovery = async (recoveryId, payload) =>
  (await api.post(`/payouts/recoveries/${recoveryId}/reject`, payload)).data;

export const getGroupLedger = async (chitId, params = {}) =>
  (await api.get(`/payouts/chits/${chitId}/ledger`, { params })).data;

export const listReconciliations = async (chitId) =>
  (await api.get(`/payouts/chits/${chitId}/reconciliations`)).data;

export const runReconciliation = async (chitId, payload) =>
  (await api.post(`/payouts/chits/${chitId}/reconciliations`, payload)).data;

export const listAdvances = async (chitId) =>
  (await api.get(`/payouts/chits/${chitId}/advances`)).data;

export const authorizeAdvance = async (chitId, payload) =>
  (await api.post(`/payouts/chits/${chitId}/advances/authorize`, payload, await withConfirmation())).data;

export const submitAdvanceFunding = async (advanceId, payload) =>
  (await api.post(`/payouts/advances/${advanceId}/submit-funding`, payload, await withConfirmation())).data;

export const verifyAdvanceFunding = async (advanceId, payload = {}) =>
  (await api.post(`/payouts/advances/${advanceId}/verify-funding`, payload, await withConfirmation())).data;

export const rejectAdvanceFunding = async (advanceId, payload) =>
  (await api.post(`/payouts/advances/${advanceId}/reject-funding`, payload)).data;

export const cancelAdvance = async (advanceId, payload = {}) =>
  (await api.post(`/payouts/advances/${advanceId}/cancel`, payload)).data;

export const reverseAdvance = async (advanceId, payload) =>
  (await api.post(`/payouts/advances/${advanceId}/reverse`, payload, await withConfirmation())).data;

export const listInterGroupTransfers = async (params = {}) =>
  (await api.get("/payouts/transfers", { params })).data;

export const createInterGroupTransfer = async (payload) =>
  (await api.post("/payouts/transfers", payload, await withConfirmation())).data;

export const completeInterGroupTransfer = async (transferId, payload = {}) =>
  (await api.post(`/payouts/transfers/${transferId}/complete`, payload, await withConfirmation())).data;

export const disputeInterGroupTransfer = async (transferId, payload) =>
  (await api.post(`/payouts/transfers/${transferId}/dispute`, payload)).data;

export const reverseInterGroupTransfer = async (transferId, payload) =>
  (await api.post(`/payouts/transfers/${transferId}/reverse`, payload, await withConfirmation())).data;


export const listTreasuryConversions = async (chitId) =>
  (await api.get(`/payouts/chits/${chitId}/treasury-conversions`)).data;

export const initiateTreasuryConversion = async (chitId, payload) =>
  (await api.post(`/payouts/chits/${chitId}/treasury-conversions`, payload, await withConfirmation())).data;

export const verifyTreasuryConversion = async (conversionId, payload) =>
  (await api.post(`/payouts/treasury-conversions/${conversionId}/verify`, payload, await withConfirmation())).data;

export const rejectTreasuryConversion = async (conversionId, payload) =>
  (await api.post(`/payouts/treasury-conversions/${conversionId}/reject`, payload)).data;

export const disputeTreasuryConversion = async (conversionId, payload) =>
  (await api.post(`/payouts/treasury-conversions/${conversionId}/dispute`, payload)).data;

export const reverseTreasuryConversion = async (conversionId, payload) =>
  (await api.post(`/payouts/treasury-conversions/${conversionId}/reverse`, payload, await withConfirmation())).data;
