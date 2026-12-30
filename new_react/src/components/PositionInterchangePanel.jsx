import { useCallback, useEffect, useState } from "react";
import ResponsiveTable from "./ResponsiveTable";
import {
  getEligibleInterchangeMembers,
  listInterchangeRequests,
  initiateInterchangeRequest,
  respondInterchangeRequest,
  withdrawInterchangeRequest,
  reviewInterchangeRequest,
} from "../api/positionInterchangeApi";
import { confirmSensitiveAction } from "../utils/actionConfirmation";
import { getStoredUser } from "../utils/authStorage";
import { useLanguage } from "../languageContext";

function makeKey() {
  return `pir-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function PositionInterchangePanel({ chitId, isAdmin, chit, onSwapped }) {
  const { t } = useLanguage();
  const currentUser = getStoredUser();
  const [eligibleInfo, setEligibleInfo] = useState(null);
  const [requests, setRequests] = useState([]);
  const [targetMemberId, setTargetMemberId] = useState("");
  const [requestReason, setRequestReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadData = useCallback(async () => {
    if (!chit || chit.type !== "FIXED") return;
    setLoading(true);
    try {
      const [elig, reqs] = await Promise.all([
        getEligibleInterchangeMembers(chitId),
        listInterchangeRequests(chitId),
      ]);
      setEligibleInfo(elig);
      setRequests(reqs);
      setError("");
    } catch (err) {
      setError(err.response?.data?.message || t("Unable to load position interchange details."));
    } finally {
      setLoading(false);
    }
  }, [chitId, chit, t]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  if (!chit || chit.type !== "FIXED") return null;

  const eligibleCandidates = (eligibleInfo?.candidates || []).filter((c) => c.eligible);
  const myUserId = Number(currentUser?.user_id || currentUser?.id || 0);

  const handleInitiate = async (e) => {
    e.preventDefault();
    if (!targetMemberId) return;
    setBusyId("initiate");
    setError("");
    setNotice("");
    try {
      const confirmation = await confirmSensitiveAction("POSITION_INTERCHANGE_INITIATE");
      await initiateInterchangeRequest(
        chitId,
        {
          target_member_id: Number(targetMemberId),
          request_reason: requestReason.trim() || undefined,
          client_request_key: makeKey(),
        },
        confirmation
      );
      setTargetMemberId("");
      setRequestReason("");
      setNotice(t("Position interchange request sent. Expires in 72 hours."));
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || err.message || t("Unable to initiate position interchange."));
    } finally {
      setBusyId(null);
    }
  };

  const handleRespond = async (requestId, action) => {
    setBusyId(`respond-${requestId}`);
    setError("");
    setNotice("");
    try {
      const confirmation =
        action === "ACCEPT" ? await confirmSensitiveAction("POSITION_INTERCHANGE_ACCEPT") : null;
      await respondInterchangeRequest(chitId, requestId, { action }, confirmation);
      setNotice(
        action === "ACCEPT"
          ? t("Interchange accepted. Pending organizer approval.")
          : t("Interchange request declined.")
      );
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || err.message || t("Unable to respond to interchange request."));
      await loadData();
    } finally {
      setBusyId(null);
    }
  };

  const handleWithdraw = async (requestId) => {
    setBusyId(`withdraw-${requestId}`);
    setError("");
    setNotice("");
    try {
      await withdrawInterchangeRequest(chitId, requestId, {});
      setNotice(t("Interchange request withdrawn."));
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || t("Unable to withdraw interchange request."));
    } finally {
      setBusyId(null);
    }
  };

  const handleReview = async (requestId, action) => {
    setBusyId(`review-${requestId}`);
    setError("");
    setNotice("");
    try {
      const confirmation =
        action === "APPROVE" ? await confirmSensitiveAction("POSITION_INTERCHANGE_APPROVE") : null;
      await reviewInterchangeRequest(chitId, requestId, { action }, confirmation);
      setNotice(
        action === "APPROVE"
          ? t("Positions exchanged atomically. Financial history remains unchanged.")
          : t("Interchange request rejected by organizer.")
      );
      await loadData();
      if (action === "APPROVE" && onSwapped) await onSwapped();
    } catch (err) {
      setError(err.response?.data?.message || err.message || t("Unable to review interchange request."));
      await loadData();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="glass-card" aria-labelledby="position-interchange-heading" style={{ marginTop: "1.5rem" }}>
      <div className="flex-between mb-2">
        <h2 id="position-interchange-heading">{t("Member Position Interchange")}</h2>
        <span className="badge badge-primary">
          {chit.chit_format || "CF2"} • {t("Current Month")}: {eligibleInfo?.current_active_month ?? "-"}
        </span>
      </div>
      <p className="text-muted" style={{ fontSize: "0.9rem", marginBottom: "1rem" }}>
        {t("Position Interchange exchanges future payout months between two existing members. No money, installments, or member accounts are transferred.")}
      </p>

      {error && <div className="alert alert-danger">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      {!isAdmin && eligibleInfo && (
        <div style={{ marginBottom: "1.25rem" }}>
          <p>
            <strong>{t("Your current payout position")}:</strong>{" "}
            <span className="badge badge-primary">
              {t("Month")} {eligibleInfo.my_position || "-"}
            </span>
          </p>
          {eligibleInfo.my_overdue_cleared === false && (
            <div className="alert alert-warning">{eligibleInfo.my_overdue_reason}</div>
          )}

          {eligibleCandidates.length > 0 ? (
            <form onSubmit={handleInitiate} style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginTop: "0.75rem" }}>
              <select
                className="modern-input"
                aria-label={t("Select eligible member")}
                value={targetMemberId}
                onChange={(e) => setTargetMemberId(e.target.value)}
                required
                disabled={busyId !== null}
              >
                <option value="">{t("Select eligible member & position")}</option>
                {eligibleCandidates.map((c) => (
                  <option key={c.member_id} value={c.member_id}>
                    {c.member_name} — {t("Month")} {c.assigned_month}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="modern-input"
                placeholder={t("Reason (optional)")}
                maxLength={200}
                value={requestReason}
                onChange={(e) => setRequestReason(e.target.value)}
                disabled={busyId !== null}
              />
              <button className="btn btn-primary" type="submit" disabled={busyId !== null || !targetMemberId}>
                {busyId === "initiate" ? t("Submitting…") : t("Request Position Swap")}
              </button>
            </form>
          ) : (
            !loading && (
              <p className="text-muted" style={{ fontSize: "0.85rem" }}>
                {t("No eligible future positions are currently available for interchange.")}
              </p>
            )
          )}
        </div>
      )}

      <h3>{isAdmin ? t("Organizer Interchange Queue & History") : t("Your Interchange Requests & History")}</h3>
      {requests.length === 0 ? (
        <p className="text-muted">{t("No position interchange requests yet.")}</p>
      ) : (
        <div className="table-container">
          <ResponsiveTable className="modern-table">
            <thead>
              <tr>
                <th>{t("Initiator")}</th>
                <th>{t("Recipient")}</th>
                <th>{t("Positions")}</th>
                <th>{t("Consent & Checks")}</th>
                <th>{t("Status")}</th>
                <th>{t("Expires")}</th>
                <th className="text-right">{t("Action")}</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((r) => {
                const isTarget = Number(r.target_member_id) === myUserId;
                const isInitiator = Number(r.initiator_member_id) === myUserId;
                return (
                  <tr key={r.interchange_request_id}>
                    <td>{r.initiator_name}</td>
                    <td>{r.target_name}</td>
                    <td>
                      #{r.initiator_original_month} ↔ #{r.target_original_month}
                    </td>
                    <td>
                      <small>
                        {t("Recipient")}: {r.target_consent_status} | {t("Early-pay")}:{" "}
                        {r.early_payment_check_passed ? "OK" : "Blocked"} | {t("Overdue")}:{" "}
                        {r.overdue_clearance_check_passed ? "OK" : "Blocked"}
                      </small>
                    </td>
                    <td>
                      <span className={`badge ${r.status === "COMPLETED" ? "badge-success" : r.status.startsWith("PENDING") ? "badge-warning" : "badge-secondary"}`}>
                        {r.status}
                      </span>
                    </td>
                    <td>{r.expires_at ? new Date(r.expires_at).toLocaleString("en-IN") : "-"}</td>
                    <td className="text-right" style={{ display: "flex", gap: "6px", justifyContent: "flex-end", flexWrap: "wrap" }}>
                      {!isAdmin && isTarget && r.status === "PENDING_SECOND_MEMBER_CONSENT" && (
                        <>
                          <button
                            className="btn btn-primary"
                            disabled={busyId !== null}
                            onClick={() => handleRespond(r.interchange_request_id, "ACCEPT")}
                          >
                            {t("Accept")}
                          </button>
                          <button
                            className="btn btn-secondary"
                            disabled={busyId !== null}
                            onClick={() => handleRespond(r.interchange_request_id, "REJECT")}
                          >
                            {t("Reject")}
                          </button>
                        </>
                      )}
                      {!isAdmin &&
                        ((isInitiator && ["PENDING_SECOND_MEMBER_CONSENT", "PENDING_ORGANIZER_APPROVAL"].includes(r.status)) ||
                          (isTarget && r.status === "PENDING_ORGANIZER_APPROVAL")) && (
                          <button
                            className="btn btn-secondary"
                            disabled={busyId !== null}
                            onClick={() => handleWithdraw(r.interchange_request_id)}
                          >
                            {t("Withdraw")}
                          </button>
                        )}
                      {isAdmin && r.status === "PENDING_ORGANIZER_APPROVAL" && (
                        <>
                          <button
                            className="btn btn-primary"
                            disabled={busyId !== null}
                            onClick={() => handleReview(r.interchange_request_id, "APPROVE")}
                          >
                            {t("Approve Swap")}
                          </button>
                          <button
                            className="btn btn-secondary"
                            disabled={busyId !== null}
                            onClick={() => handleReview(r.interchange_request_id, "REJECT")}
                          >
                            {t("Reject")}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </ResponsiveTable>
        </div>
      )}
    </section>
  );
}
