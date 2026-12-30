import ResponsiveTable from "../components/ResponsiveTable";
import SubscriptionPanel from "../components/SubscriptionPanel";
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { activateChit, deleteChit, getChitDetails, inviteMember, previewFixedPayout, releasePayout, setGroupCommission } from "../api/chitApi";
import ReserveSettlement from "../components/ReserveSettlement";
import DirectPayoutWorkspace from "../components/DirectPayoutWorkspace";
import PositionInterchangePanel from "../components/PositionInterchangePanel";
import { getRole } from "../utils/authStorage";
import MemberVerificationLookup from "../components/MemberVerificationLookup";
import GroupChat from '../components/GroupChat';
import InvitationHistory from '../components/InvitationHistory';
import { useLanguage } from '../languageContext';

function ChitDetailsPage() {
  const {t}=useLanguage();
  const [search,setSearch]=useSearchParams();
  const chatOpen=search.get('tab')==='chat';
  const navigate = useNavigate();
  const { chitId } = useParams();
  const role = getRole();
  const [details, setDetails] = useState(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [invitePhone, setInvitePhone] = useState("");
  const [inviteLoading, setInviteLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [activating, setActivating] = useState(false);
  const [releasingMonth, setReleasingMonth] = useState(null);
  const [payoutReview,setPayoutReview]=useState(null);
  const [successMessage, setSuccessMessage] = useState("");
  const [commissionDraft, setCommissionDraft] = useState("");
  const [commissionLoading, setCommissionLoading] = useState(false);
  const reserveCommission = details?.chit.commission_model === "CF2_RESERVE";
  const monthlyCommission = details?.chit.commission_model === "MONTHLY_DEDUCTED";
  const showsCommission = monthlyCommission || details?.chit.chit_format === "CF2";
  const money = (amount) => Number(amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 });
  const payoutLabels = {
    READY: "Ready to release",
    RELEASED: "Payout released",
    AWAITING_MEMBER: "Awaiting assigned member",
    AWAITING_PAYMENT: "Awaiting member payments",
    AWAITING_PREVIOUS_PAYOUT: "Previous payout pending",
    NOT_DUE: "Upcoming month",
    NOT_CONFIGURED: "Payout amount missing",
    INSUFFICIENT_FUNDS: "Insufficient group funds",
    INACTIVE: "Group not active",
    COMMISSION_NOT_CONFIGURED: "Admin commission not set",
  };
  const [inviteEligibility, setInviteEligibility] = useState(null);

  const loadDetails = useCallback(async () => {
    try {
      const data = await getChitDetails(chitId);
      setDetails(data);
      setErrorMessage("");
    } catch (error) {
      setErrorMessage(
        error.response?.data?.message || "Unable to retrieve chit group details at this time."
      );
    }
  }, [chitId]);

  useEffect(() => {
    loadDetails();
    window.addEventListener("focus", loadDetails);
    return () => window.removeEventListener("focus", loadDetails);
  }, [loadDetails]);

  const handleActivate = async () => {
    setActivating(true); setErrorMessage(''); setSuccessMessage('');
    try { await activateChit(chitId); await loadDetails(); setSuccessMessage('Chit group activated successfully.'); }
    catch (error) { setErrorMessage(error.response?.data?.message || 'Unable to activate the group.'); }
    finally { setActivating(false); }
  };

  const handleReviewPayout = async (payout) => {
    setReleasingMonth(payout.month_number);setErrorMessage('');setSuccessMessage('');setPayoutReview(null);
    try {setPayoutReview(await previewFixedPayout(chitId,payout.month_number));}
    catch(error){setErrorMessage(error.response?.data?.message||'Unable to review payout.');}
    finally{setReleasingMonth(null);}
  };
  const handleReleasePayout = async () => {
    setReleasingMonth(payoutReview.installment_number);setErrorMessage('');setSuccessMessage('');
    try {
      const result=await releasePayout(chitId,payoutReview.installment_number,payoutReview.preview_token);
      setPayoutReview(null);await loadDetails();
      setSuccessMessage(`Simulated payout: ₹${money(result.payout.amount)} credited after ₹${money(result.payout.withheld)} in dues and fines. No bank transfer was made.`);
    } catch(error){setPayoutReview(null);await loadDetails();setErrorMessage(error.response?.data?.message||'Unable to release payout.');}
    finally{setReleasingMonth(null);}
  };

  const handleSaveCommission = async (event) => {
    event.preventDefault();
    setCommissionLoading(true);
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await setGroupCommission(chitId, Number(commissionDraft));
      await loadDetails();
      setSuccessMessage(`One-time group commission of ₹${money(commissionDraft)} saved.`);
      setCommissionDraft("");
    } catch (error) {
      setErrorMessage(error.response?.data?.message || "Unable to save the commission amount.");
    } finally {
      setCommissionLoading(false);
    }
  };


  const handleInvite = async (e) => {
    e.preventDefault();
    if (!invitePhone || !inviteEligibility?.verified || inviteEligibility.phone !== invitePhone.trim()) return;
    setInviteLoading(true);
    try {
      await inviteMember(chitId, invitePhone);
      alert("Invitation sent successfully!");
      setInvitePhone("");
      setInviteEligibility(null);
      await loadDetails();
    } catch (error) {
      alert(error.response?.data?.message || "Failed to send invitation.");
    } finally {
      setInviteLoading(false);
    }
  };

  const handleDeleteChit = async () => {
    if (!details?.chit) return;

    const chitName = details.chit.group_name || `Chit #${chitId}`;
    const confirmed = window.confirm(
      `Delete "${chitName}"? This will remove the chit group, members, invitations, rules, payments, and auction records. This cannot be undone.`
    );

    if (!confirmed) return;

    setDeleteLoading(true);
    try {
      await deleteChit(chitId);
      alert("Chit group deleted successfully.");
      navigate("/admin");
    } catch (error) {
      const apiError = error.response?.data;
      const message =
        apiError?.message ||
        (typeof apiError === "string" && apiError.includes("Cannot DELETE")
          ? "Backend server needs a restart before chit delete is available."
          : null) ||
        "Failed to delete chit group.";
      alert(message);
    } finally {
      setDeleteLoading(false);
    }
  };

  const getStatusBadge = (status) => {
    switch (status) {
      case "ACTIVE":
      case "PAID_ON_TIME":
      case "COMPLETED":
        return <span className="badge badge-success">{status}</span>;
      case "DEFAULTER":
      case "UNPAID":
      case "LEFT":
        return <span className="badge badge-danger">{status}</span>;
      case "LATE_PAYMENT":
      case "PENDING":
        return <span className="badge badge-warning">{status}</span>;
      default:
        return <span className="badge badge-primary">{status}</span>;
    }
  };

  return (
    <div>
      {/* Navbar */}
      <nav className="navbar">
        <div className="nav-brand">Checkchit</div>
        <div className="nav-links">
          <button className="btn btn-secondary" onClick={() => navigate(role === "ADMIN" ? "/admin" : "/member")}>
            {t("Dashboard")}
          </button>
        </div>
      </nav>

      <div className="glass-container">
        <div className="comm-tabs"><button className={`btn ${chatOpen?'btn-secondary':'btn-primary'}`} onClick={()=>setSearch({})}>{t('Group details')}</button><button className={`btn ${chatOpen?'btn-primary':'btn-secondary'}`} onClick={()=>setSearch({tab:'chat'})}>{t('Chat & Updates')}</button></div>
        {chatOpen ? <GroupChat key={chitId} chitId={chitId}/> : <>
        {/* Header Title */}
        <div className="view-header">
          <div className="view-title-area">
            <h1>{details?.chit?.group_name || "Chit Scheme Details"}</h1>
            <p className="view-subtitle">Members, payments and payout schedule.</p>
          </div>
          <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
            {role === "ADMIN" && details && (
              <button
                className="btn btn-danger"
                onClick={handleDeleteChit}
                disabled={deleteLoading}
              >
                {deleteLoading ? "Deleting..." : "Delete Chit"}
              </button>
            )}
            <button className="btn btn-secondary" onClick={() => navigate(-1)}>Back</button>
          </div>
        </div>

        {role === "ADMIN" && <SubscriptionPanel chitId={chitId} />}
        {errorMessage && <div className="alert alert-danger">{errorMessage}</div>}
        {successMessage && <div className="alert alert-success" role="status">{successMessage}</div>}

        {details && (
          <div style={{ display: "flex", flexDirection: "column", gap: "2rem" }}>
            {role === 'ADMIN' && ['DRAFT','WAITING_CONFIG','WAITING_MEMBERS','READY_TO_START'].includes(details.chit.status) && (
              <section className="alert alert-info group-activation" aria-label="Group activation">
                <h2>Waiting to start</h2>
                <p>{details.membership?.message}</p>
                <p>Review the saved schedule and members below before activating the group.</p>
                <div className="group-activation-actions">
                <button className="btn btn-secondary" onClick={loadDetails}>Refresh membership</button>
                <button className="btn btn-primary" disabled={activating || !details.membership?.ready || (details.chit.type === 'FIXED' && !details.simulation?.isValid)} onClick={handleActivate}>
                  {activating ? 'Activating...' : 'Activate chit group'}
                </button>
                </div>
              </section>
            )}
            
            {/* Core Chit Info Block */}
            <div className="stats-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
              <div className="stat-card accent">
                <span className="stat-label">Total Pool Value</span>
                <span className="stat-value" style={{ color: "var(--accent)" }}>
                  ₹{Number(details.chit.chit_value).toLocaleString("en-IN")}
                </span>
                <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.25rem" }}>
                  Chit #{details.chit.chit_id} ({details.chit.type === "FIXED" ? `Non-Auction ${details.chit.chit_format || "CF2"}` : "Auction Chit"})
                </span>
              </div>

              <div className="stat-card primary">
                <span className="stat-label">{details.chit.type === "FIXED" ? "Base Default Installment" : "Monthly Installment"}</span>
                <span className="stat-value">
                  ₹{Number(details.chit.monthly_installment).toLocaleString("en-IN")}
                </span>
                <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.25rem" }}>
                  Status: <strong>{details.chit.status === "PAYOUT_PENDING" ? "Payout Pending" : details.chit.status}</strong>
                </span>
              </div>

              <div className="stat-card success">
                <span className="stat-label">Duration & Members</span>
                <span className="stat-value" style={{ color: "var(--success)" }}>
                  {details.chit.duration_months} mo
                </span>
                <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.25rem" }}>
                  Capacity: {details.members.length} / {details.chit.total_members} members
                </span>
              </div>

              <div className="stat-card warning">
                <span className="stat-label">{details.chit.type === "FIXED" ? "Post-Availing Installment" : "Admin Commission"}</span>
                <span className="stat-value" style={{ color: "var(--warning)" }}>
                  {details.chit.type === "FIXED"
                    ? `₹${Number(details.chit.post_availing_installment || 0).toLocaleString("en-IN")}`
                    : `${(Number(details.chit.admin_commission_rate || 0.05) * 100).toFixed(2)}%`}
                </span>
                <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.25rem" }}>
                  {details.chit.type === "FIXED"
                    ? "Paid from month after payout"
                    : `Timing: ${details.chit.commission_payout_timing || "MONTHLY"}`}
                </span>
              </div>
            </div>

            {details.chit.type === "FIXED" && details.payouts && (
              <section className="fixed-payout-section" aria-labelledby="payout-heading">
                <div className="fixed-payout-header">
                  <h2 id="payout-heading">Member Payouts</h2>
                  <span className="badge badge-primary">
                    {details.payouts.released_count} / {details.chit.duration_months} released
                  </span>
                </div>
                {details.chit.status === "PAYOUT_PENDING" && (
                  <div className="alert alert-info">All installments are paid. Payouts or final settlement review may still be pending.</div>
                )}
                {role === "ADMIN" && details.payouts.can_configure_commission && (
                  <form className="group-commission-form" onSubmit={handleSaveCommission}>
                    <div className="form-group">
                      <label htmlFor="legacy-group-commission" className="form-label">One-Time Admin Commission for Entire Group (₹)</label>
                      <input id="legacy-group-commission" className="form-input" type="number" min="0" step="0.01"
                        value={commissionDraft} onChange={(event) => setCommissionDraft(event.target.value)} required />
                    </div>
                    <button className="btn btn-primary" type="submit" disabled={commissionLoading}>
                      {commissionLoading ? "Saving..." : "Save Commission"}
                    </button>
                  </form>
                )}
                <dl className="fixed-payout-totals">
                  <div><dt>Payouts Released</dt><dd>₹{money(details.payouts.total_released)}</dd></div>
                  <div><dt>Available Group Funds</dt><dd>₹{money(details.payouts.available_balance)}</dd></div>
                  <div><dt>Payouts Pending</dt><dd>{details.payouts.pending_count}</dd></div>
                  <div><dt>Penalties Collected</dt><dd>₹{money(details.payouts.penalties_collected)}</dd></div>
                  {showsCommission && <>
                    <div><dt>{reserveCommission ? "Monthly Commission from Reserve" : monthlyCommission ? "Monthly Commission Deducted from Payout" : "One-Time Group Commission"}</dt><dd>{details.payouts.commission_configured ? `₹${money(details.payouts.configured_commission_amount)}` : "Not set"}</dd></div>
                    <div><dt>Commission Collected</dt><dd>₹{money(details.payouts.commission_collected)}</dd></div>
                    <div><dt>Commission Pending</dt><dd>{details.payouts.commission_configured ? `₹${money(details.payouts.commission_pending)}` : "Not set"}</dd></div>
                  </>}
                </dl>
                <div className="table-container">
                  <ResponsiveTable className="modern-table">
                    <thead>
                      <tr>
                        <th>{t("Month")}</th><th>{t("Member")}</th>{monthlyCommission && <th>Gross Payout</th>}<th>{monthlyCommission ? "Net Member Payout" : "Payout Amount"}</th><th>Month Collection</th><th>Payout Status</th>
                        {showsCommission && <th>{(monthlyCommission || reserveCommission) ? "Monthly Commission" : "Group Commission"}</th>}
                        {role === "ADMIN" && <th className="text-right">{t("Action")}</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {details.payouts.schedule.map((payout) => (
                        <tr key={payout.month_number}>
                          <td data-label="Month"><span>{t("Month")} {payout.month_number}</span></td>
                          <td data-label="Member"><strong>{payout.member_name || "Unassigned"}</strong></td>
                          {monthlyCommission && <td data-label="Gross Payout"><span>₹{money(payout.gross_payout_amount)}</span></td>}
                          <td data-label="Payout Amount"><span>₹{money(payout.payout_amount)}</span>{payout.status==='RELEASED'&&<small> Net payout: ₹{money(payout.net_payout)}; dues deducted: ₹{money(payout.withheld)}</small>}</td>
                          <td data-label="Month Collection"><span>₹{money(payout.collected_amount)}</span></td>
                          <td data-label="Payout Status">
                            <span className={`badge ${payout.status === "RELEASED" ? "badge-success" : "badge-warning"}`}>
                              {payoutLabels[payout.status] || payout.status}
                            </span>
                            {payout.released_at && <div className="payout-release-date">{new Date(payout.released_at).toLocaleDateString("en-IN")}</div>}
                          </td>
                          {showsCommission && <td data-label={(monthlyCommission || reserveCommission) ? "Monthly Commission" : "Group Commission"}><span>{details.payouts.commission_configured ? `₹${money(reserveCommission ? payout.reserve_commission_paid : payout.commission_amount)}` : "Not set"}</span></td>}
                          {role === "ADMIN" && (
                            <td className="text-right payout-action">
                              {payout.status !== "RELEASED" && (
                                <button className="btn btn-primary" disabled={!payout.can_review || releasingMonth !== null}
                                  onClick={() => handleReviewPayout(payout)}>
                                  {releasingMonth === payout.month_number ? "Please wait..." : "Review Payout"}
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </ResponsiveTable>
                </div>
              </section>
            )}

            {payoutReview&&role==='ADMIN'&&Number(payoutReview.chit_id)===Number(chitId)&&<section className="glass-card">
              <h2>Review Month {payoutReview.installment_number} payout</h2>
              <p>Direct Payout Obligation: creates an explicit member prize &amp; organizer commission obligation directly via Cash, UPI, or Bank Transfer.</p>
              <p>Configured member payout: ₹{money(payoutReview.configured_payout)}. Dues and fines deducted: ₹{money(payoutReview.withheld)}. Member receives: <strong>₹{money(payoutReview.net_payout)}</strong>.</p>
              <p>Dues remaining: ₹{money(payoutReview.remaining_dues)}. Commission obligation: ₹{money(payoutReview.commission)}. {reserveCommission&&'Reserve commissions retain their existing schedule and final review.'}</p>
              <p>Unencumbered custody available: ₹{money(payoutReview.available_collections)}. Collection shortfall: <strong>₹{money(payoutReview.admin_funding)}</strong>.</p>
              <ResponsiveTable className="data-table"><thead><tr><th>Installment</th><th>Principal deducted</th><th>Fine deducted</th><th>Result</th></tr></thead><tbody>{payoutReview.deductions.map(d=><tr key={d.installment_number}><td>{d.installment_number}</td><td>₹{money(d.principal)}</td><td>₹{money(d.fine)}</td><td>{d.cleared?'Cleared':'Partly paid'}</td></tr>)}</tbody></ResponsiveTable>
              <button className="btn btn-primary" disabled={!payoutReview.can_release||releasingMonth!==null} onClick={handleReleasePayout}>Record direct payout obligation</button>
              <button className="btn btn-secondary" disabled={releasingMonth!==null} onClick={()=>setPayoutReview(null)}>Cancel</button>
            </section>}

            <DirectPayoutWorkspace chitId={chitId} isAdmin={role === "ADMIN"} />

            {details.chit.type === "FIXED" && (
              <PositionInterchangePanel chitId={chitId} isAdmin={role === "ADMIN"} chit={details.chit} onSwapped={loadDetails} />
            )}

            {reserveCommission && role === "ADMIN" && <ReserveSettlement chitId={chitId} closed={details.chit.status === "CLOSED"} transferred={details.payouts.final_balance_transferred} onClosed={loadDetails} />}
            {/* Fixed Slots Schedule (if Fixed Chit) */}
            {details.chit.type === "FIXED" && details.slots && details.slots.length > 0 && (
              <div className="glass-card">
                <h2 className="mb-4">{details.chit.chit_format || "CF2"} Position & Payout Month Schedule</h2>
                <div className="table-container" style={{ border: "none", margin: 0 }}>
                  <ResponsiveTable className="modern-table">
                    <thead>
                      <tr>
                        <th>Position / Payout Month</th>
                        <th>Claimed Member Name</th>
                        <th>Invited Phone / Email</th>
                        <th>Token</th>
                        <th className="text-right">{t("Status")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {details.slots.map((slot) => (
                        <tr key={slot.slot_id}>
                          <td style={{ fontWeight: "700", color: "var(--primary-light)" }}>
                            Position {slot.assigned_month} / Month {slot.assigned_month}
                          </td>
                          <td><strong>{slot.claimed_member_name || slot.member_name || "Unclaimed"}</strong></td>
                          <td><code>{slot.invitee_phone || slot.invitee_email || "N/A"}</code></td>
                          <td>
                            {slot.invitation_token ? (
                              <code style={{ fontSize: "0.75rem", background: "rgba(255,255,255,0.05)", padding: "2px 6px", borderRadius: "4px" }}>
                                {slot.invitation_token.substring(0, 12)}...
                              </code>
                            ) : (
                              "N/A"
                            )}
                          </td>
                          <td className="text-right">{getStatusBadge(slot.status)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </ResponsiveTable>
                </div>
              </div>
            )}

            {/* Split Section: Details + Auction preview */}
            <div className="responsive-columns" style={{ display: "grid", gridTemplateColumns: details.chit.type === "FIXED" ? "1fr" : "1.2fr 1fr", gap: "2rem" }}>
              
              {/* Members directory */}
              <div className="glass-card">
                <div className="flex-between mb-4">
                  <h2>Enrolled Members</h2>
                  {/* Join button removed - Members can only join via Admin invite */}
                </div>

                {role === "ADMIN" && (
                  <form onSubmit={handleInvite} style={{ display: "flex", gap: "10px", marginBottom: "1rem", flexWrap: "wrap" }}>
                    <p style={{ width: "100%" }}>You and the member must both complete Aadhaar and issued PAN verification before an invitation can be sent.</p>
                    <input
                      type="text"
                      className="modern-input"
                      style={{ flex: 1 }}
                      placeholder="Enter member phone number to invite"
                      value={invitePhone}
                      onChange={(e) => { setInvitePhone(e.target.value); setInviteEligibility(null); }}
                      disabled={inviteLoading}
                    />
                    <MemberVerificationLookup phone={invitePhone} onResult={setInviteEligibility} />
                    <button type="submit" className="btn btn-primary" disabled={inviteLoading || !inviteEligibility?.verified || inviteEligibility.phone !== invitePhone.trim()}>
                      {inviteLoading ? "Inviting..." : "Send Invite"}
                    </button>
                  </form>
                )}

                {details.members.length === 0 ? (
                  <div className="text-center" style={{ padding: "2rem 0" }}>
                    <p style={{ color: "var(--text-muted)" }}>No members have joined this scheme yet.</p>
                  </div>
                ) : (
                  <div className="table-container" style={{ border: "none", margin: 0 }}>
                    <ResponsiveTable className="modern-table">
                      <thead>
                        <tr>
                          <th>{t("Name")}</th>
                          <th>Phone</th>
                          {role === "ADMIN" && <th>{t("Identity verification")}</th>}
                          <th>{details.chit.type === "FIXED" ? "Payout Position" : "Auction Winner?"}</th>
                          <th className="text-right">{t("Status")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {details.members.map((member) => (
                          <tr key={member.member_id}>
                            <td><strong>{member.name}</strong></td>
                            <td><code>{member.phone}</code></td>
                            {role === "ADMIN" && <td>{member.kyc_verified ? member.kyc_simulated ? "Simulation passed" : "Verified" : "Not verified"}</td>}
                            <td>
                              {details.chit.type === "FIXED" ? (
                                <span className="badge badge-primary">{t("Month")} {member.assigned_month || "-"}</span>
                              ) : member.has_won_auction ? (
                                <span className="badge badge-success">Won Payout</span>
                              ) : (
                                <span style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>Eligible</span>
                              )}
                            </td>
                            <td className="text-right">{getStatusBadge(member.status)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </ResponsiveTable>
                  </div>
                )}
              </div>

              {details.chit.type !== "FIXED" && <div className="glass-card">
                <h2>Auction prize</h2>
                <p>Highest rupee discount wins. The prize before dues and fines is the chit value minus the winning discount.</p>
                <p>Opening bid: {money(Number(details.chit.chit_value)*Number(details.chit.admin_commission_rate))} INR.</p>
                <p>Declaring a winner does not release money. Commission, dividends and dues are settled in the payout step.</p>
                <button className="btn btn-primary" onClick={()=>navigate('/auctions')}>View auctions</button>
              </div>}

            </div>

            {role === 'ADMIN' && <InvitationHistory chitId={chitId} onChange={loadDetails}/>}
            {/* Split Section 2: Payments + Completed Auctions */}
            <div className="responsive-columns" style={{ display: "grid", gridTemplateColumns: details.chit.type === "FIXED" ? "minmax(0, 1fr)" : "1.2fr 1fr", gap: "2rem" }}>
              
              {/* Payment ledger */}
              <div className="glass-card">
                <h2 className="mb-4">{t("Installment Payments Ledger")}</h2>
                {details.payments.length === 0 ? (
                  <div className="text-center" style={{ padding: "2.5rem 0" }}>
                    <p style={{ color: "var(--text-muted)" }}>No payments recorded for this chit group yet.</p>
                  </div>
                ) : (
                  <div className="table-container" style={{ border: "none", margin: 0 }}>
                    <ResponsiveTable className="modern-table">
                      <thead>
                        <tr>
                          <th>{t("Member")}</th>
                          <th>{t("Installment")}</th>
                          <th>{t("Amount Paid")}</th>
                          <th className="text-right">{t("Status")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {details.payments.map((payment) => (
                          <tr key={payment.payment_id}>
                            <td><strong>{payment.member_name}</strong></td>
                            <td>{t("Month")} <code>#{payment.installment_number}</code></td>
                            <td>₹{Number(payment.amount_paid).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
                            <td className="text-right">{getStatusBadge(payment.payment_status)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </ResponsiveTable>
                  </div>
                )}
              </div>

              {/* Auction ledger */}
              {details.chit.type !== "FIXED" && <div className="glass-card">
                <h2 className="mb-4">Auction Archives</h2>
                {details.auctions.length === 0 ? (
                  <div className="text-center" style={{ padding: "2.5rem 0" }}>
                    <p style={{ color: "var(--text-muted)" }}>No monthly auctions have occurred yet.</p>
                  </div>
                ) : (
                  <div className="table-container" style={{ border: "none", margin: 0 }}>
                    <ResponsiveTable className="modern-table">
                      <thead>
                        <tr>
                          <th>{t("Month")}</th>
                          <th>{t("Winner Name")}</th>
                          <th>Discount</th>
                          <th className="text-right">{t("Status")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {details.auctions.map((auction) => (
                          <tr key={auction.auction_id}>
                            <td>{t("Month")} <code>#{auction.installment_number}</code></td>
                            <td>
                              {auction.winner_name ? (
                                <strong>{auction.winner_name}</strong>
                              ) : (
                                <span style={{ color: "var(--text-muted)" }}>Undecided</span>
                              )}
                            </td>
                            <td>
                              {auction.winning_discount_percent ? (
                                <span style={{ color: "var(--success)", fontWeight: "600" }}>{auction.winning_discount_percent}%</span>
                              ) : (
                                "N/A"
                              )}
                            </td>
                            <td className="text-right">{getStatusBadge(auction.status)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </ResponsiveTable>
                  </div>
                )}
              </div>}

            </div>

          </div>
        )}
        </>}
      </div>
    </div>
  );
}

export default ChitDetailsPage;
