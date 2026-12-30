import { useCallback, useEffect, useState } from "react";
import ResponsiveTable from "./ResponsiveTable";
import {
  acknowledgeCashDisbursement,
  authorizeAdvance,
  cancelAdvance,
  cancelDisbursement,
  cancelMethodChange,
  completeInterGroupTransfer,
  confirmDisbursement,
  createInterGroupTransfer,
  disputeDisbursement,
  disputeTreasuryConversion,
  getChitPayouts,
  getGroupLedger,
  getPayoutReceipt,
  initiateTreasuryConversion,
  listInterGroupTransfers,
  listMethodChanges,
  listReconciliations,
  listTreasuryConversions,
  markDisbursementDebited,
  proposeMethodChange,
  recordDisbursement,
  recordRecovery,
  rejectAdvanceFunding,
  rejectTreasuryConversion,
  respondMethodChange,
  reverseAdvance,
  reverseDisbursement,
  reverseInterGroupTransfer,
  reverseTreasuryConversion,
  runReconciliation,
  submitAdvanceFunding,
  verifyAdvanceFunding,
  verifyRecovery,
  verifyTreasuryConversion,
  withdrawMethodChange,
} from "../api/payoutApi";
import { exportDirectPayoutReceipt } from "../utils/mobileReceipts";

const inr = (n) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const genKey = (prefix) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export default function DirectPayoutWorkspace({ chitId, isAdmin }) {
  const [data, setData] = useState(null);
  const [methodChanges, setMethodChanges] = useState([]);
  const [ledger, setLedger] = useState([]);
  const [reconciliations, setReconciliations] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [treasuryConversions, setTreasuryConversions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Disbursement form state
  const [disbForm, setDisbForm] = useState({
    payout_source_type: "",
    source_id: "",
    amount: "",
    payment_method: "UPI",
    reference_number: "",
    transfer_execution_state: "DEBITED",
    method_change_request_id: "",
  });

  // Advance form state
  const [advForm, setAdvForm] = useState({
    funding_channel: "BANK",
    authorized_amount: "",
    target_key: "",
    reason: "",
  });

  // Inter-group transfer form state
  const [transferForm, setTransferForm] = useState({
    destination_chit_id: "",
    transfer_channel: "BANK",
    amount: "",
    reason: "",
  });

  // Treasury conversion form state
  const [treasForm, setTreasForm] = useState({
    direction: "TREASURY_BANK_TO_CASH",
    amount: "",
    reference_number: "",
    evidence_type: "BANK_WITHDRAWAL_SLIP",
    evidence_reference: "",
  });

  // Reconciliation form state
  const [recForm, setRecForm] = useState({
    reported_cash_balance: "",
    reported_bank_balance: "",
    notes: "",
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [payoutsRes, mcRes, ledgerRes] = await Promise.all([
        getChitPayouts(chitId),
        listMethodChanges({ chitId }),
        getGroupLedger(chitId, { limit: 50 }),
      ]);
      setData(payoutsRes);
      setMethodChanges(mcRes?.requests || []);
      setLedger(ledgerRes?.entries || []);
      if (isAdmin) {
        const [recRes, trRes, treasRes] = await Promise.all([
          listReconciliations(chitId),
          listInterGroupTransfers({ chitId }),
          listTreasuryConversions(chitId),
        ]);
        setReconciliations(recRes?.reconciliations || []);
        setTransfers(trRes?.transfers || []);
        setTreasuryConversions(treasRes?.conversions || []);
      }
    } catch (e) {
      setError(e.response?.data?.message || "Unable to load direct payout details.");
    } finally {
      setLoading(false);
    }
  }, [chitId, isAdmin]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const runAction = async (fn, successMsg) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
      if (successMsg) setNotice(successMsg);
      await loadAll();
    } catch (e) {
      setError(e.response?.data?.message || "Action failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleDisburse = async (e) => {
    e.preventDefault();
    await runAction(
      () =>
        recordDisbursement({
          payout_source_type: disbForm.payout_source_type,
          source_id: Number(disbForm.source_id),
          amount: Number(disbForm.amount),
          payment_method: disbForm.payment_method,
          ...(disbForm.payment_method !== "CASH"
            ? {
                reference_number: disbForm.reference_number,
                transfer_execution_state: disbForm.transfer_execution_state,
              }
            : {}),
          ...(disbForm.method_change_request_id
            ? { method_change_request_id: Number(disbForm.method_change_request_id) }
            : {}),
          client_request_key: genKey("disb"),
        }),
      "Direct payout disbursement recorded."
    );
    setDisbForm((f) => ({ ...f, source_id: "", amount: "", reference_number: "" }));
  };

  const handleExportReceipt = async (disbursementId) => {
    await runAction(async () => {
      const res = await getPayoutReceipt(disbursementId);
      await exportDirectPayoutReceipt(res.receipt);
    }, "Direct payout receipt exported.");
  };

  if (loading && !data) {
    return (
      <section className="glass-card" aria-label="Direct Payouts">
        <h2>Direct Payouts &amp; Custody</h2>
        <p>Loading direct payout obligations...</p>
      </section>
    );
  }

  const custody = data?.custody;
  const openAuctions = (data?.auction_obligations || []).filter((o) => Number(o.outstanding_to_disburse) > 0);
  const openFixed = (data?.fixed_obligations || []).filter((o) => Number(o.outstanding_to_disburse) > 0);
  const openResiduals = (data?.obligations || []).filter((o) => Number(o.outstanding_to_disburse) > 0);
  const openCommissions = (data?.commission_obligations || []).filter((o) => Number(o.outstanding_to_disburse) > 0);
  const advances = data?.advances || [];

  return (
    <section className="glass-card" aria-labelledby="direct-payouts-heading">
      <h2 id="direct-payouts-heading">Direct Payouts, Custody &amp; Ledger</h2>
      {error && <div className="alert alert-danger" role="alert">{error}</div>}
      {notice && <div className="alert alert-success" role="status">{notice}</div>}

      {isAdmin && custody && (
        <div className="stats-grid" style={{ marginBottom: "1rem" }}>
          <div className="stat-card">
            <span className="stat-label">Cash On Hand</span>
            <span className="stat-value">{inr(custody.cash_on_hand)}</span>
            <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>Available: {inr(custody.cash_available)}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Bank Balance</span>
            <span className="stat-value">{inr(custody.bank_balance)}</span>
            <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>Available: {inr(custody.bank_available)}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Unencumbered Available</span>
            <span className="stat-value">{inr(custody.total_unencumbered_available)}</span>
            <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>Held Reserves: {inr(custody.total_held_reserves)}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Tier 3 Commission Pool</span>
            <span className="stat-value">{inr(custody.tier3_commission_available)}</span>
            <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
              Advance Due: {inr(custody.total_consumed_advance_outstanding)}
            </span>
          </div>
        </div>
      )}

      {/* Open Member & Commission Obligations */}
      <h3 className="mt-2">Payout Obligations</h3>
      <ResponsiveTable className="modern-table">
        <thead>
          <tr>
            <th>Type</th>
            <th>Recipient</th>
            <th>Obligation</th>
            <th>Confirmed</th>
            <th>Outstanding</th>
            <th>Status</th>
            {isAdmin && <th>Action</th>}
          </tr>
        </thead>
        <tbody>
          {openAuctions.map((o) => (
            <tr key={`auc-${o.auction_id}`}>
              <td>AUCTION (M{o.installment_number})</td>
              <td>{o.member_name || `Member #${o.winner_id}`}</td>
              <td>{inr(o.net_prize_obligation)}</td>
              <td>{inr(o.confirmed_paid_amount)}</td>
              <td>{inr(o.outstanding_to_disburse)}</td>
              <td>{o.payout_status}</td>
              {isAdmin && (
                <td>
                  <button
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() =>
                      setDisbForm({
                        payout_source_type: "AUCTION",
                        source_id: String(o.auction_id),
                        amount: String(o.outstanding_to_disburse),
                        payment_method: o.reservation_preference === "CASH" ? "CASH" : "UPI",
                        reference_number: "",
                        transfer_execution_state: "DEBITED",
                        method_change_request_id: "",
                      })
                    }
                  >
                    Disburse
                  </button>
                </td>
              )}
            </tr>
          ))}
          {openFixed.map((o) => (
            <tr key={`fix-${o.payout_id}`}>
              <td>FIXED (M{o.installment_number})</td>
              <td>{o.member_name || `Member #${o.member_id}`}</td>
              <td>{inr(o.net_prize_obligation)}</td>
              <td>{inr(o.confirmed_paid_amount)}</td>
              <td>{inr(o.outstanding_to_disburse)}</td>
              <td>{o.payout_status}</td>
              {isAdmin && (
                <td>
                  <button
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() =>
                      setDisbForm({
                        payout_source_type: "FIXED",
                        source_id: String(o.payout_id),
                        amount: String(o.outstanding_to_disburse),
                        payment_method: o.reservation_preference === "CASH" ? "CASH" : "UPI",
                        reference_number: "",
                        transfer_execution_state: "DEBITED",
                        method_change_request_id: "",
                      })
                    }
                  >
                    Disburse
                  </button>
                </td>
              )}
            </tr>
          ))}
          {openResiduals.map((o) => (
            <tr key={`res-${o.residual_payout_id}`}>
              <td>DIVIDEND_RESIDUAL</td>
              <td>{o.member_name || `Member #${o.member_id}`}</td>
              <td>{inr(o.obligation_amount)}</td>
              <td>{inr(o.confirmed_paid_amount)}</td>
              <td>{inr(o.outstanding_to_disburse)}</td>
              <td>{o.status}</td>
              {isAdmin && (
                <td>
                  <button
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() =>
                      setDisbForm({
                        payout_source_type: "DIVIDEND_RESIDUAL",
                        source_id: String(o.residual_payout_id),
                        amount: String(o.outstanding_to_disburse),
                        payment_method: o.reservation_preference === "CASH" ? "CASH" : "UPI",
                        reference_number: "",
                        transfer_execution_state: "DEBITED",
                        method_change_request_id: "",
                      })
                    }
                  >
                    Disburse
                  </button>
                </td>
              )}
            </tr>
          ))}
          {isAdmin &&
            openCommissions.map((c) => (
              <tr key={`comm-${c.commission_obligation_id}`}>
                <td>COMMISSION ({c.source_kind})</td>
                <td>Organizer</td>
                <td>{inr(c.gross_commission_amount)}</td>
                <td>{inr(c.confirmed_paid_amount)}</td>
                <td>{inr(c.outstanding_to_disburse)}</td>
                <td>{c.status}</td>
                <td>
                  <button
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() =>
                      setDisbForm({
                        payout_source_type: "ORGANIZER_COMMISSION",
                        source_id: String(c.commission_obligation_id),
                        amount: String(c.outstanding_to_disburse),
                        payment_method: "BANK_TRANSFER",
                        reference_number: "",
                        transfer_execution_state: "DEBITED",
                        method_change_request_id: "",
                      })
                    }
                  >
                    Disburse Commission
                  </button>
                </td>
              </tr>
            ))}
          {openAuctions.length + openFixed.length + openResiduals.length + (isAdmin ? openCommissions.length : 0) === 0 && (
            <tr>
              <td colSpan={isAdmin ? 7 : 6}>No open direct payout obligations.</td>
            </tr>
          )}
        </tbody>
      </ResponsiveTable>

      {isAdmin && disbForm.source_id && (
        <form onSubmit={handleDisburse} className="glass-card" style={{ marginTop: "1rem" }}>
          <h4>Record Direct Disbursement ({disbForm.payout_source_type} #{disbForm.source_id})</h4>
          <div className="grid-2">
            <label>
              Amount (INR)
              <input
                className="form-input"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={disbForm.amount}
                onChange={(e) => setDisbForm({ ...disbForm, amount: e.target.value })}
              />
            </label>
            <label>
              Payment Method
              <select
                className="form-select"
                value={disbForm.payment_method}
                onChange={(e) => setDisbForm({ ...disbForm, payment_method: e.target.value })}
              >
                <option value="UPI">UPI</option>
                <option value="BANK_TRANSFER">BANK_TRANSFER</option>
                <option value="CASH">CASH</option>
              </select>
            </label>
            {disbForm.payment_method !== "CASH" && (
              <>
                <label>
                  UTR / Bank Reference
                  <input
                    className="form-input"
                    required
                    value={disbForm.reference_number}
                    onChange={(e) => setDisbForm({ ...disbForm, reference_number: e.target.value })}
                  />
                </label>
                <label>
                  Execution State
                  <select
                    className="form-select"
                    value={disbForm.transfer_execution_state}
                    onChange={(e) => setDisbForm({ ...disbForm, transfer_execution_state: e.target.value })}
                  >
                    <option value="DEBITED">DEBITED</option>
                    <option value="NOT_DEBITED">NOT_DEBITED</option>
                  </select>
                </label>
              </>
            )}
            <label>
              Method Change Request ID (optional)
              <input
                className="form-input"
                type="number"
                min="1"
                placeholder="Approved request ID"
                value={disbForm.method_change_request_id}
                onChange={(e) => setDisbForm({ ...disbForm, method_change_request_id: e.target.value })}
              />
            </label>
          </div>
          <div className="btn-group" style={{ marginTop: "0.75rem" }}>
            <button type="submit" className="btn btn-primary" disabled={busy}>Submit Disbursement</button>
            {["AUCTION", "FIXED", "DIVIDEND_RESIDUAL"].includes(disbForm.payout_source_type) && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => {
                  const reason = window.prompt("Reason for requesting payout method change:");
                  if (reason) {
                    runAction(
                      () =>
                        proposeMethodChange({
                          payout_source_type: disbForm.payout_source_type,
                          source_id: Number(disbForm.source_id),
                          requested_method: disbForm.payment_method,
                          authorized_amount: Number(disbForm.amount),
                          reason,
                        }),
                      "Method-change consent request sent to member."
                    );
                  }
                }}
              >
                Request Method Change
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setDisbForm((f) => ({ ...f, source_id: "" }))}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Disbursements History */}
      <h3 className="mt-2">Disbursement Transactions</h3>
      <ResponsiveTable className="modern-table">
        <thead>
          <tr>
            <th>ID</th>
            <th>Source</th>
            <th>Recipient</th>
            <th>Method / Ref</th>
            <th>Amount</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {(data?.disbursements || []).map((d) => (
            <tr key={d.disbursement_id}>
              <td>#{d.disbursement_id}</td>
              <td>{d.payout_source_type}</td>
              <td>{d.member_name || d.recipient_role}</td>
              <td>{d.payment_method} {d.reference_number ? `(${d.reference_number})` : ""}</td>
              <td>{inr(d.amount)}</td>
              <td>{d.status}</td>
              <td>
                <div className="btn-group">
                  {!isAdmin && d.status === "PENDING_ACK" && (
                    <button
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => acknowledgeCashDisbursement(d.disbursement_id, {}),
                          "Cash payout acknowledged."
                        )
                      }
                    >
                      Acknowledge Cash
                    </button>
                  )}
                  {!isAdmin && ["PENDING_ACK", "PENDING_TRANSFER_DEBITED", "CONFIRMED"].includes(d.status) && (
                    <button
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() => {
                        const reason = window.prompt("Reason for disputing this payout:");
                        if (reason) {
                          runAction(() => disputeDisbursement(d.disbursement_id, { reason }), "Dispute recorded.");
                        }
                      }}
                    >
                      Dispute
                    </button>
                  )}
                  {isAdmin && d.status === "PENDING_TRANSFER_NOT_DEBITED" && (
                    <button
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() =>
                        runAction(() => markDisbursementDebited(d.disbursement_id, {}), "Marked debited.")
                      }
                    >
                      Mark Debited
                    </button>
                  )}
                  {isAdmin && ["PENDING_TRANSFER_NOT_DEBITED", "PENDING_TRANSFER_DEBITED"].includes(d.status) && (
                    <button
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        runAction(() => confirmDisbursement(d.disbursement_id, {}), "Disbursement confirmed.")
                      }
                    >
                      Confirm
                    </button>
                  )}
                  {isAdmin && ["PENDING_ACK", "PENDING_TRANSFER_NOT_DEBITED"].includes(d.status) && (
                    <button
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() => {
                        const reason = window.prompt("Reason for cancelling disbursement:");
                        if (reason) {
                          runAction(() => cancelDisbursement(d.disbursement_id, { reason }), "Disbursement cancelled.");
                        }
                      }}
                    >
                      Cancel
                    </button>
                  )}
                  {isAdmin && ["PENDING_TRANSFER_DEBITED", "CONFIRMED"].includes(d.status) && d.payment_method !== "CASH" && (
                    <button
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() => {
                        const reason = window.prompt("Reason for reversing debited transfer:");
                        if (reason) {
                          runAction(() => reverseDisbursement(d.disbursement_id, { reason }), "Disbursement reversed; recovery required.");
                        }
                      }}
                    >
                      Reverse
                    </button>
                  )}
                  {isAdmin && ["REVERSED", "FAILED_AFTER_DEBIT"].includes(d.status) && Number(d.recovered_amount || 0) < Number(d.amount) && (
                    <button
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() => {
                        const amt = window.prompt("Recovered amount (INR):", String(Number(d.amount) - Number(d.recovered_amount || 0)));
                        const ref = amt ? window.prompt("Bank recovery reference:") : null;
                        if (amt && ref) {
                          runAction(
                            () =>
                              recordRecovery(d.disbursement_id, {
                                recovered_amount: Number(amt),
                                recovery_reference: ref,
                                client_request_key: genKey("rec"),
                              }),
                            "Recovery claim recorded (pending independent verification)."
                          );
                        }
                      }}
                    >
                      Record Recovery
                    </button>
                  )}
                  {isAdmin && ["REVERSED", "FAILED_AFTER_DEBIT"].includes(d.status) && Number(d.recovered_amount || 0) < Number(d.amount) && (
                    <button
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() => {
                        const recId = window.prompt("Recovery ID to verify:");
                        const ref = recId ? window.prompt("Verification reference:") : null;
                        if (recId && ref) {
                          runAction(
                            () =>
                              verifyRecovery(Number(recId), {
                                verification_method: "MANUAL_CHECKER",
                                verification_reference: ref,
                              }),
                            "Recovery verified."
                          );
                        }
                      }}
                    >
                      Verify Recovery
                    </button>
                  )}
                  {d.status === "CONFIRMED" && (
                    <button
                      className="btn btn-secondary"
                      disabled={busy}
                      onClick={() => handleExportReceipt(d.disbursement_id)}
                    >
                      Receipt
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
          {(data?.disbursements || []).length === 0 && (
            <tr>
              <td colSpan={7}>No disbursements recorded yet.</td>
            </tr>
          )}
        </tbody>
      </ResponsiveTable>

      {/* Method-Change Consent Requests */}
      {methodChanges.length > 0 && (
        <>
          <h3 className="mt-2">Method-Change Consent Requests</h3>
          <ResponsiveTable className="modern-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Source</th>
                <th>Requested Method</th>
                <th>Authorized</th>
                <th>Consumed</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {methodChanges.map((mc) => (
                <tr key={mc.change_request_id}>
                  <td>#{mc.change_request_id}</td>
                  <td>{mc.payout_source_type}</td>
                  <td>{mc.requested_method}</td>
                  <td>{inr(mc.authorized_amount)}</td>
                  <td>{inr(mc.consumed_amount)}</td>
                  <td>{mc.consent_status}</td>
                  <td>
                    {!isAdmin && mc.consent_status === "PENDING_MEMBER_CONSENT" && (
                      <div className="btn-group">
                        <button
                          className="btn btn-primary"
                          disabled={busy}
                          onClick={() =>
                            runAction(
                              () => respondMethodChange(mc.change_request_id, { decision: "APPROVE" }),
                              "Method change approved."
                            )
                          }
                        >
                          Approve
                        </button>
                        <button
                          className="btn btn-secondary"
                          disabled={busy}
                          onClick={() =>
                            runAction(
                              () => respondMethodChange(mc.change_request_id, { decision: "REJECT" }),
                              "Method change declined."
                            )
                          }
                        >
                          Reject
                        </button>
                      </div>
                    )}
                    {!isAdmin && mc.consent_status === "APPROVED" && Number(mc.consumed_amount) === 0 && (
                      <button
                        className="btn btn-secondary"
                        disabled={busy}
                        onClick={() =>
                          runAction(() => withdrawMethodChange(mc.change_request_id, {}), "Consent withdrawn.")
                        }
                      >
                        Withdraw
                      </button>
                    )}
                    {isAdmin && mc.consent_status === "PENDING_MEMBER_CONSENT" && (
                      <button
                        className="btn btn-secondary"
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => cancelMethodChange(mc.change_request_id, {}),
                            "Method-change request cancelled."
                          )
                        }
                      >
                        Cancel
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        </>
      )}

      {/* Organizer Advances & Reconciliation (Admin) */}
      {isAdmin && (
        <div style={{ marginTop: "1.25rem" }}>
          <h3>Organizer Advances ({advances.length})</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const [target_source_type, rawId] = String(advForm.target_key || "").split(":");
              if (!target_source_type || !rawId) {
                setError("Select a target obligation before authorizing an organizer advance.");
                return;
              }
              runAction(
                () =>
                  authorizeAdvance(chitId, {
                    funding_channel: advForm.funding_channel,
                    authorized_amount: Number(advForm.authorized_amount),
                    target_source_type,
                    target_id: Number(rawId),
                    reason: advForm.reason,
                    client_request_key: genKey("adv"),
                  }),
                "Advance authorized (unfunded until externally verified)."
              );
              setAdvForm({ funding_channel: "BANK", authorized_amount: "", target_key: "", reason: "" });
            }}
            className="grid-2"
            style={{ marginBottom: "0.75rem" }}
          >
            <select
              className="form-select"
              required
              value={advForm.target_key}
              onChange={(e) => setAdvForm({ ...advForm, target_key: e.target.value })}
            >
              <option value="">Select target obligation...</option>
              {openAuctions.map((o) => (
                <option key={`AUCTION:${o.obligation_id}`} value={`AUCTION:${o.obligation_id}`}>
                  AUCTION #{o.obligation_id} ({inr(o.outstanding_to_disburse)} due)
                </option>
              ))}
              {openFixed.map((o) => (
                <option key={`FIXED:${o.payout_id}`} value={`FIXED:${o.payout_id}`}>
                  FIXED #{o.payout_id} ({inr(o.outstanding_to_disburse)} due)
                </option>
              ))}
              {openResiduals.map((o) => (
                <option key={`DIVIDEND_RESIDUAL:${o.residual_payout_id}`} value={`DIVIDEND_RESIDUAL:${o.residual_payout_id}`}>
                  DIVIDEND_RESIDUAL #{o.residual_payout_id} ({inr(o.outstanding_to_disburse)} due)
                </option>
              ))}
            </select>
            <select
              className="form-select"
              value={advForm.funding_channel}
              onChange={(e) => setAdvForm({ ...advForm, funding_channel: e.target.value })}
            >
              <option value="BANK">BANK</option>
              <option value="CASH">CASH</option>
            </select>
            <input
              className="form-input"
              type="number"
              step="0.01"
              min="1"
              required
              placeholder="Advance amount (INR)"
              value={advForm.authorized_amount}
              onChange={(e) => setAdvForm({ ...advForm, authorized_amount: e.target.value })}
            />
            <input
              className="form-input"
              required
              minLength={5}
              placeholder="Reason for advance"
              value={advForm.reason}
              onChange={(e) => setAdvForm({ ...advForm, reason: e.target.value })}
            />
            <button type="submit" className="btn btn-secondary" disabled={busy}>Authorize Advance</button>
          </form>

          {advances.length > 0 && (
            <ResponsiveTable className="modern-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Channel</th>
                  <th>Received</th>
                  <th>Consumed</th>
                  <th>Unconsumed</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {advances.map((a) => (
                  <tr key={a.advance_id}>
                    <td>#{a.advance_id}</td>
                    <td>{a.funding_channel}</td>
                    <td>{inr(a.received_amount)}</td>
                    <td>{inr(a.consumed_amount)}</td>
                    <td>{inr(a.unconsumed_remaining)}</td>
                    <td>{a.status}</td>
                    <td>
                      <div className="btn-group">
                        {a.status === "AUTHORIZED_UNFUNDED" && (
                          <button
                            className="btn btn-secondary"
                            disabled={busy}
                            onClick={() => {
                              const ref = window.prompt("Deposit/bank reference:");
                              if (ref) {
                                runAction(
                                  () =>
                                    submitAdvanceFunding(a.advance_id, {
                                      claimed_amount: Number(a.authorized_amount),
                                      deposit_reference: ref,
                                    }),
                                  "Advance funding claim submitted for independent verification."
                                );
                              }
                            }}
                          >
                            Submit Funding
                          </button>
                        )}
                        {["AUTHORIZED_UNFUNDED", "PENDING_VERIFICATION"].includes(a.status) && (
                          <button
                            className="btn btn-secondary"
                            disabled={busy}
                            onClick={() => {
                              const reason = window.prompt("Reason for cancelling advance:");
                              if (reason) {
                                runAction(() => cancelAdvance(a.advance_id, { reason }), "Advance cancelled.");
                              }
                            }}
                          >
                            Cancel
                          </button>
                        )}
                        {a.status === "PENDING_VERIFICATION" && (
                          <>
                            <button
                              className="btn btn-primary"
                              disabled={busy}
                              onClick={() => {
                                const method = window.prompt("Verification method (CASH_DEPOSIT_VOUCHER / INDEPENDENT_CHECKER):", "CASH_DEPOSIT_VOUCHER");
                                const ref = method ? window.prompt("Verification reference:") : null;
                                if (method && ref) {
                                  runAction(
                                    () =>
                                      verifyAdvanceFunding(a.advance_id, {
                                        verification_method: method,
                                        verification_reference: ref,
                                      }),
                                    "Advance funding verified."
                                  );
                                }
                              }}
                            >
                              Verify Funding
                            </button>
                            <button
                              className="btn btn-secondary"
                              disabled={busy}
                              onClick={() => {
                                const reason = window.prompt("Reason for rejecting funding claim:");
                                if (reason) {
                                  runAction(() => rejectAdvanceFunding(a.advance_id, { reason }), "Advance funding rejected.");
                                }
                              }}
                            >
                              Reject
                            </button>
                          </>
                        )}
                        {a.status === "CONFIRMED_UNCONSUMED" && (
                          <button
                            className="btn btn-secondary"
                            disabled={busy}
                            onClick={() => {
                              const reason = window.prompt("Reason for reversing unconsumed advance:");
                              if (reason) {
                                runAction(
                                  () => reverseAdvance(a.advance_id, { reason }),
                                  "Unconsumed advance reversed."
                                );
                              }
                            }}
                          >
                            Reverse Unconsumed
                          </button>
                        )}
                        {["PARTIALLY_CONSUMED", "FULLY_CONSUMED", "PARTIALLY_REPAID"].includes(a.status) &&
                          Number(a.consumed_amount || 0) - Number(a.repaid_amount || 0) > 0 && (
                            <button
                              className="btn btn-primary"
                              disabled={busy}
                              onClick={() =>
                                setDisbForm({
                                  payout_source_type: "ADVANCE_REPAYMENT",
                                  source_id: String(a.advance_id),
                                  amount: String((Number(a.consumed_amount || 0) - Number(a.repaid_amount || 0)).toFixed(2)),
                                  payment_method: "BANK_TRANSFER",
                                  reference_number: "",
                                  transfer_execution_state: "DEBITED",
                                  method_change_request_id: "",
                                })
                              }
                            >
                              Repay
                            </button>
                          )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}

          <h3 className="mt-2">Inter-Group Transfers ({transfers.length})</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runAction(
                () =>
                  createInterGroupTransfer({
                    source_chit_id: Number(chitId),
                    destination_chit_id: Number(transferForm.destination_chit_id),
                    transfer_channel: transferForm.transfer_channel,
                    amount: Number(transferForm.amount),
                    reason: transferForm.reason,
                    client_request_key: genKey("igt"),
                  }),
                "Inter-group transfer initiated."
              );
              setTransferForm({ destination_chit_id: "", transfer_channel: "BANK", amount: "", reason: "" });
            }}
            className="grid-2"
            style={{ marginBottom: "0.75rem" }}
          >
            <input
              className="form-input"
              type="number"
              min="1"
              required
              placeholder="Destination Chit ID"
              value={transferForm.destination_chit_id}
              onChange={(e) => setTransferForm({ ...transferForm, destination_chit_id: e.target.value })}
            />
            <select
              className="form-select"
              value={transferForm.transfer_channel}
              onChange={(e) => setTransferForm({ ...transferForm, transfer_channel: e.target.value })}
            >
              <option value="BANK">BANK</option>
              <option value="CASH">CASH</option>
            </select>
            <input
              className="form-input"
              type="number"
              step="0.01"
              min="0.01"
              required
              placeholder="Transfer amount (INR)"
              value={transferForm.amount}
              onChange={(e) => setTransferForm({ ...transferForm, amount: e.target.value })}
            />
            <input
              className="form-input"
              required
              minLength={5}
              placeholder="Reason for inter-group transfer"
              value={transferForm.reason}
              onChange={(e) => setTransferForm({ ...transferForm, reason: e.target.value })}
            />
            <button type="submit" className="btn btn-secondary" disabled={busy}>Initiate Transfer</button>
          </form>
          {transfers.length > 0 && (
            <ResponsiveTable className="modern-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>From → To</th>
                  <th>Channel</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {transfers.map((tr) => (
                  <tr key={tr.transfer_id}>
                    <td>#{tr.transfer_id}</td>
                    <td>#{tr.source_chit_id} → #{tr.destination_chit_id}</td>
                    <td>{tr.transfer_channel}</td>
                    <td>{inr(tr.amount)}</td>
                    <td>{tr.status}</td>
                    <td>
                      <div className="btn-group">
                        {["PENDING", "IN_TRANSIT"].includes(tr.status) && (
                          <button
                            className="btn btn-primary"
                            disabled={busy}
                            onClick={() => {
                              const ref = window.prompt("Transfer completion reference:");
                              if (ref) {
                                runAction(
                                  () => completeInterGroupTransfer(tr.transfer_id, { reference_number: ref }),
                                  "Inter-group transfer completed."
                                );
                              }
                            }}
                          >
                            Complete
                          </button>
                        )}
                        {tr.status === "COMPLETED" && (
                          <button
                            className="btn btn-secondary"
                            disabled={busy}
                            onClick={() => {
                              const reason = window.prompt("Reason for reversing inter-group transfer:");
                              if (reason) {
                                runAction(
                                  () => reverseInterGroupTransfer(tr.transfer_id, { reason }),
                                  "Inter-group transfer reversed."
                                );
                              }
                            }}
                          >
                            Reverse
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}

          <h3 className="mt-2">Internal Treasury Conversions ({treasuryConversions.length})</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runAction(
                () =>
                  initiateTreasuryConversion(chitId, {
                    direction: treasForm.direction,
                    amount: Number(treasForm.amount),
                    reference_number: treasForm.reference_number,
                    evidence_type: treasForm.evidence_type,
                    evidence_reference: treasForm.evidence_reference,
                    client_request_key: genKey("treas"),
                  }),
                "Treasury conversion initiated (source locked; pending independent verification)."
              );
              setTreasForm({
                direction: "TREASURY_BANK_TO_CASH",
                amount: "",
                reference_number: "",
                evidence_type: "BANK_WITHDRAWAL_SLIP",
                evidence_reference: "",
              });
            }}
            className="grid-2"
            style={{ marginBottom: "0.75rem" }}
          >
            <select
              className="form-select"
              value={treasForm.direction}
              onChange={(e) => {
                const dir = e.target.value;
                setTreasForm({
                  ...treasForm,
                  direction: dir,
                  evidence_type: dir === "TREASURY_BANK_TO_CASH" ? "BANK_WITHDRAWAL_SLIP" : "BANK_DEPOSIT_SLIP",
                });
              }}
            >
              <option value="TREASURY_BANK_TO_CASH">BANK → CASH (Withdrawal)</option>
              <option value="TREASURY_CASH_TO_BANK">CASH → BANK (Deposit)</option>
            </select>
            <input
              className="form-input"
              type="number"
              step="0.01"
              min="0.01"
              required
              placeholder="Conversion amount (INR)"
              value={treasForm.amount}
              onChange={(e) => setTreasForm({ ...treasForm, amount: e.target.value })}
            />
            <input
              className="form-input"
              required
              minLength={6}
              placeholder="Bank / slip reference (6+ chars)"
              value={treasForm.reference_number}
              onChange={(e) => setTreasForm({ ...treasForm, reference_number: e.target.value })}
            />
            <select
              className="form-select"
              value={treasForm.evidence_type}
              onChange={(e) => setTreasForm({ ...treasForm, evidence_type: e.target.value })}
            >
              {treasForm.direction === "TREASURY_BANK_TO_CASH" ? (
                <>
                  <option value="BANK_WITHDRAWAL_SLIP">BANK_WITHDRAWAL_SLIP</option>
                  <option value="ATM_RECEIPT">ATM_RECEIPT</option>
                </>
              ) : (
                <option value="BANK_DEPOSIT_SLIP">BANK_DEPOSIT_SLIP</option>
              )}
            </select>
            <input
              className="form-input"
              required
              minLength={4}
              placeholder="Evidence reference"
              value={treasForm.evidence_reference}
              onChange={(e) => setTreasForm({ ...treasForm, evidence_reference: e.target.value })}
            />
            <button type="submit" className="btn btn-secondary" disabled={busy}>Initiate Treasury Conversion</button>
          </form>
          {treasuryConversions.length > 0 && (
            <ResponsiveTable className="modern-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Direction</th>
                  <th>Amount</th>
                  <th>Ref</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {treasuryConversions.map((tc) => (
                  <tr key={tc.conversion_id}>
                    <td>#{tc.conversion_id}</td>
                    <td>{tc.direction === "TREASURY_BANK_TO_CASH" ? "BANK → CASH" : "CASH → BANK"}</td>
                    <td>{inr(tc.amount)}</td>
                    <td>{tc.reference_number}</td>
                    <td>{tc.status}</td>
                    <td>
                      <div className="btn-group">
                        {["PENDING_VERIFICATION", "DISPUTED"].includes(tc.status) && !tc.verified_at && (
                          <>
                            <button
                              className="btn btn-primary"
                              disabled={busy}
                              onClick={() => {
                                const src = window.prompt("Verification source (INDEPENDENT_CO_ADMIN / PHYSICAL_CASH_RECONCILIATION):", "INDEPENDENT_CO_ADMIN");
                                const ref = src ? window.prompt("Verification reference:") : null;
                                if (src && ref) {
                                  runAction(
                                    () => verifyTreasuryConversion(tc.conversion_id, { verification_source: src, verification_reference: ref }),
                                    "Treasury conversion confirmed."
                                  );
                                }
                              }}
                            >
                              Verify
                            </button>
                            <button
                              className="btn btn-secondary"
                              disabled={busy}
                              onClick={() => {
                                const reason = window.prompt("Reason for rejecting conversion:");
                                if (reason) {
                                  runAction(() => rejectTreasuryConversion(tc.conversion_id, { reason }), "Treasury conversion rejected.");
                                }
                              }}
                            >
                              Reject
                            </button>
                          </>
                        )}
                        {["PENDING_VERIFICATION", "CONFIRMED"].includes(tc.status) && (
                          <button
                            className="btn btn-secondary"
                            disabled={busy}
                            onClick={() => {
                              const reason = window.prompt("Reason for disputing conversion:");
                              if (reason) {
                                runAction(() => disputeTreasuryConversion(tc.conversion_id, { reason }), "Treasury conversion disputed.");
                              }
                            }}
                          >
                            Dispute
                          </button>
                        )}
                        {["CONFIRMED", "DISPUTED"].includes(tc.status) && tc.verified_at && (
                          <button
                            className="btn btn-secondary"
                            disabled={busy}
                            onClick={() => {
                              const reason = window.prompt("Reason for reversing confirmed conversion:");
                              if (reason) {
                                runAction(() => reverseTreasuryConversion(tc.conversion_id, { reason }), "Treasury conversion reversed.");
                              }
                            }}
                          >
                            Reverse
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}

          <h3 className="mt-2">Group Reconciliation</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runAction(
                () =>
                  runReconciliation(chitId, {
                    reported_cash_balance: Number(recForm.reported_cash_balance),
                    reported_bank_balance: Number(recForm.reported_bank_balance),
                    notes: recForm.notes,
                  }),
                "Reconciliation recorded (non-mutating)."
              );
            }}
            className="grid-2"
          >
            <input
              className="form-input"
              type="number"
              step="0.01"
              min="0"
              required
              placeholder="Reported Cash Balance"
              value={recForm.reported_cash_balance}
              onChange={(e) => setRecForm({ ...recForm, reported_cash_balance: e.target.value })}
            />
            <input
              className="form-input"
              type="number"
              step="0.01"
              min="0"
              required
              placeholder="Reported Bank Balance"
              value={recForm.reported_bank_balance}
              onChange={(e) => setRecForm({ ...recForm, reported_bank_balance: e.target.value })}
            />
            <input
              className="form-input"
              placeholder="Notes (optional)"
              value={recForm.notes}
              onChange={(e) => setRecForm({ ...recForm, notes: e.target.value })}
            />
            <button type="submit" className="btn btn-secondary" disabled={busy}>Record Reconciliation</button>
          </form>
          {reconciliations.length > 0 && (
            <p style={{ marginTop: "0.5rem", fontSize: "0.9rem" }}>
              Latest: <strong>{reconciliations[0].variance_status}</strong> (Cash variance:{" "}
              {inr(reconciliations[0].cash_variance)}, Bank variance: {inr(reconciliations[0].bank_variance)})
            </p>
          )}
        </div>
      )}

      {ledger.length > 0 && (
        <div style={{ marginTop: "1.25rem" }}>
          <h3>Append-Only Group Ledger (Recent {ledger.length})</h3>
          <ResponsiveTable className="modern-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Channel</th>
                <th>Type</th>
                <th>Direction</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {ledger.slice(0, 10).map((entry) => (
                <tr key={entry.ledger_entry_id}>
                  <td>{entry.effective_date}</td>
                  <td>{entry.entry_channel}</td>
                  <td>{entry.entry_type}</td>
                  <td>{entry.direction}</td>
                  <td>{inr(entry.amount)}</td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        </div>
      )}
    </section>
  );
}
