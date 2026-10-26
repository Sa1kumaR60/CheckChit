import TestCalendar from "../components/TestCalendar";
import {useLanguage} from '../languageContext';
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getAdminDashboard } from "../api/dashboardApi";
import { getWalletDetails } from "../api/walletApi";
import { adminResetMemberPassword } from "../api/authApi";
import { clearAuthSession, getStoredUser } from "../utils/authStorage";

const groupStatus = chit => chit.status === "PAYOUT_PENDING"
  ? (chit.commission_model === "CF2_RESERVE" && Number(chit.released_payout_count || 0) >= Number(chit.duration_months) ? "Final Settlement Pending" : "Payout Pending")
  : chit.status;

function AdminDashboard() {
  const {t}=useLanguage();
  const navigate = useNavigate();
  const [dashboard, setDashboard] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [resetLoading, setResetLoading] = useState(false);
  const [selectedChitId, setSelectedChitId] = useState(null);
  const [user] = useState(() => getStoredUser());

  const handleAdminResetPassword = async (memberId, memberName) => {
    if (!window.confirm(`Initiate secure password reset for member ${memberName}? A reset code will be dispatched directly to their phone/email.`)) {
      return;
    }
    setResetLoading(true);
    try {
      const res = await adminResetMemberPassword(memberId);
      alert(res.message || "Password reset initiated successfully!");
    } catch (err) {
      alert(err.response?.data?.message || "Failed to initiate password reset.");
    } finally {
      setResetLoading(false);
    }
  };

  const loadData = async () => {
    try {
      const dbData = await getAdminDashboard();
      setDashboard(dbData);
      
      const walletData = await getWalletDetails();
      setWallet(walletData.wallet);
      setErrorMessage("");
    } catch (error) {
      setErrorMessage(
        error.response?.data?.message || "Unable to retrieve admin dashboard analytics."
      );
    }
  };

  useEffect(() => {
    const timeoutId = window.setTimeout(loadData, 0);
    return () => window.clearTimeout(timeoutId);
  }, []);

  useEffect(() => {
    if (!dashboard?.chits?.length) return;

    const selectedExists = dashboard.chits.some(
      (chit) => String(chit.chit_id) === String(selectedChitId)
    );

    if (!selectedChitId || !selectedExists) {
      setSelectedChitId(dashboard.chits[0].chit_id);
    }
  }, [dashboard, selectedChitId]);

  const logout = () => {
    clearAuthSession();
    navigate("/");
  };

  const money = (value) =>
    Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 });

  const formatDate = (value) => (value ? new Date(value).toLocaleDateString("en-IN") : "Not set");

  const getChitLabel = (chit) =>
    chit?.type === "FIXED" ? `Non-Auction ${chit.chit_format || "CF2"}` : "Auction Chit";

  const getChitStatusBadgeClass = (status) =>
    ["ACTIVE", "COMPLETED", "CLOSED"].includes(status)
      ? "badge-success"
      : ["DRAFT", "WAITING_CONFIG", "WAITING_MEMBERS", "READY_TO_START"].includes(status)
        ? "badge-primary"
        : "badge-warning";

  const selectedChit =
    dashboard?.chits?.find((chit) => String(chit.chit_id) === String(selectedChitId)) ||
    dashboard?.chits?.[0];

  return (
    <div>
      {/* Navbar */}
      <nav className="navbar">
        <div className="nav-brand">🪙 Smart Chit Fund</div>
        <div className="nav-links">
          <div className="nav-user">
            <span>Admin: <strong>{user?.name || "Administrator"}</strong></span>
            <span style={{ color: "var(--text-muted)" }}>|</span>
            <span>Console</span>
          </div>
          <button className="btn btn-secondary" onClick={() => navigate("/profile")}>👤 Admin Profile</button>
          <button className="btn btn-secondary" onClick={() => navigate("/wallet")}>Commission Wallet</button>
          <button className="btn btn-danger" style={{ padding: "0.5rem 1rem", fontSize: "0.85rem" }} onClick={logout}>{t("Logout")}</button>
        </div>
      </nav>

      <div className="glass-container">
        <TestCalendar onAdvance={loadData} />
        {/* Header */}
        <div className="view-header">
          <div className="view-title-area">
            <h1>Admin Management Dashboard</h1>
            <p className="view-subtitle">Supervise chit groups, monitor defaults, initiate monthly bidding auctions, and audit dues.</p>
          </div>
          <div className="btn-group">
            <button className="btn btn-primary" onClick={() => navigate("/create-chit")}>Create New Chit Group</button>
            <button className="btn btn-secondary" onClick={() => navigate("/payments")}>Track Member Dues</button>
            <button className="btn btn-secondary" onClick={() => navigate("/auctions")}>Manage Live Auctions</button>
            <button className="btn btn-secondary" onClick={() => navigate("/monthly-reports")}>Monthly Reports</button>
          </div>
        </div>

        {errorMessage && <div className="alert alert-danger">{errorMessage}</div>}

        {dashboard && (
          <>
            <div className="glass-card mb-8">
              <div className="flex-between mb-4" style={{ alignItems: "flex-start", gap: "1rem", flexWrap: "wrap" }}>
                <div>
                  <h2>Chit Group Financial View</h2>
                  <p className="view-subtitle">Select one group to see commission earned and the important numbers for that chit.</p>
                </div>
              </div>

              {dashboard.chits.length === 0 ? (
                <div className="text-center" style={{ padding: "3rem 0" }}>
                  <p style={{ color: "var(--text-muted)", marginBottom: "1.5rem" }}>No chit groups created yet.</p>
                  <button className="btn btn-primary" onClick={() => navigate("/create-chit")}>Create First Chit Group</button>
                </div>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))", gap: "1.5rem" }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxHeight: "460px", overflowY: "auto", paddingRight: "0.25rem" }}>
                    {dashboard.chits.map((chit) => {
                      const isSelected = String(selectedChit?.chit_id) === String(chit.chit_id);

                      return (
                        <button
                          key={chit.chit_id}
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => setSelectedChitId(chit.chit_id)}
                          style={{
                            justifyContent: "space-between",
                            alignItems: "flex-start",
                            textAlign: "left",
                            padding: "1rem",
                            background: isSelected ? "rgba(99, 102, 241, 0.18)" : "rgba(255, 255, 255, 0.04)",
                            borderColor: isSelected ? "var(--primary)" : "var(--panel-border)",
                            boxShadow: isSelected ? "0 0 0 1px rgba(99, 102, 241, 0.35)" : "none",
                          }}
                        >
                          <span style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                            <strong style={{ color: "var(--text-primary)" }}>{chit.group_name}</strong>
                            <span style={{ color: "var(--text-muted)", fontSize: "0.78rem" }}>
                              #{chit.chit_id} | {getChitLabel(chit)} | {groupStatus(chit)}
                            </span>
                            <span style={{ color: "var(--text-secondary)", fontSize: "0.78rem" }}>
                              {chit.joined_members} / {chit.total_members} members joined
                            </span>
                          </span>
                          <span style={{ display: "flex", flexDirection: "column", gap: "0.25rem", textAlign: "right" }}>
                            <strong style={{ color: "var(--success)" }}>₹{money(chit.commission_earned)}</strong>
                            <span style={{ color: "var(--text-muted)", fontSize: "0.75rem" }}>commission</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {selectedChit && (
                    <div style={{ border: "1px solid var(--panel-border)", borderRadius: "var(--radius-md)", padding: "1.25rem", background: "rgba(10, 15, 30, 0.35)" }}>
                      <div className="flex-between mb-4" style={{ alignItems: "flex-start", gap: "1rem", flexWrap: "wrap" }}>
                        <div>
                          <span className={`badge ${getChitStatusBadgeClass(selectedChit.status)}`}>
                            {groupStatus(selectedChit)}
                          </span>
                          <h3 style={{ marginTop: "0.75rem" }}>{selectedChit.group_name}</h3>
                          <p className="view-subtitle">
                            #{selectedChit.chit_id} | {getChitLabel(selectedChit)} | Starts {formatDate(selectedChit.start_date)}
                          </p>
                        </div>
                        <button
                          className="btn btn-primary"
                          style={{ padding: "0.55rem 0.9rem", fontSize: "0.82rem" }}
                          onClick={() => navigate(`/chits/${selectedChit.chit_id}`)}
                        >
                          View Details
                        </button>
                      </div>

                      <div className="stats-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "1rem", marginBottom: "1.25rem" }}>
                        <div style={{ border: "1px solid var(--panel-border)", borderRadius: "var(--radius-sm)", padding: "1rem", background: "rgba(255, 255, 255, 0.03)" }}>
                          <span className="stat-label">Commission Earned</span>
                          <span className="stat-value" style={{ color: "var(--success)", fontSize: "1.45rem" }}>
                            ₹{money(selectedChit.commission_earned)}
                          </span>
                        </div>
                        <div style={{ border: "1px solid var(--panel-border)", borderRadius: "var(--radius-sm)", padding: "1rem", background: "rgba(255, 255, 255, 0.03)" }}>
                          <span className="stat-label">Installments Settled</span>
                          <span className="stat-value" style={{ color: "var(--accent)", fontSize: "1.45rem" }}>
                            ₹{money(selectedChit.total_collected)}
                          </span>
                        </div>
                        <div style={{ border: "1px solid var(--panel-border)", borderRadius: "var(--radius-sm)", padding: "1rem", background: "rgba(255, 255, 255, 0.03)" }}>
                          <span className="stat-label">Pending Installments</span>
                          <span className="stat-value" style={{ color: "var(--danger)", fontSize: "1.45rem" }}>
                            ₹{money(selectedChit.pending_installments)}
                          </span>
                        </div>
                      </div>

                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "1rem" }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
                          <h3 style={{ fontSize: "1rem" }}>Money Details</h3>
                          <div className="preview-row"><span>Chit Value</span><strong>₹{money(selectedChit.chit_value)}</strong></div>
                          <div className="preview-row"><span>Monthly Installment</span><strong>₹{money(selectedChit.monthly_installment)}</strong></div>
                          <div className="preview-row"><span>Post-Availing Installment</span><strong>₹{money(selectedChit.post_availing_installment)}</strong></div>
                          <div className="preview-row"><span>Reserve Fund</span><strong>₹{money(selectedChit.reserve_fund)}</strong></div>
                          <div className="preview-row"><span>{selectedChit.type === "FIXED" ? "Payouts Released" : "Locked Payout Amount"}</span><strong>₹{money(selectedChit.type === "FIXED" ? selectedChit.total_payouts_released : selectedChit.locked_auction_amount)}</strong></div>
                          {selectedChit.type === "FIXED" && <div className="preview-row"><span>Payouts Pending</span><strong>{Number(selectedChit.duration_months) - Number(selectedChit.released_payout_count || 0)}</strong></div>}
                          <div className="preview-row">
                            <span>{selectedChit.commission_model === "CF2_RESERVE" ? "Monthly Commission from Reserve" : selectedChit.commission_model === "MONTHLY_DEDUCTED" ? "Commission per Monthly Payout" : selectedChit.chit_format === "CF2" ? "One-Time Group Commission" : "Configured Commission"}</span>
                            <strong>{selectedChit.configured_commission_amount == null ? "Not set" : `₹${money(selectedChit.configured_commission_amount)}`}</strong>
                          </div>
                          {(selectedChit.chit_format === "CF2" || selectedChit.commission_model === "MONTHLY_DEDUCTED") && <div className="preview-row"><span>Commission Pending</span><strong>{selectedChit.configured_commission_amount == null ? "Not set" : `₹${money(Math.max(0, Number(selectedChit.configured_commission_amount) * (["MONTHLY_DEDUCTED", "CF2_RESERVE"].includes(selectedChit.commission_model) ? Number(selectedChit.duration_months) : 1) - Number(selectedChit.commission_earned)))}`}</strong></div>}
                        </div>

                        <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
                          <h3 style={{ fontSize: "1rem" }}>Group Activity</h3>
                          <div className="preview-row"><span>Members Joined</span><strong>{selectedChit.joined_members} / {selectedChit.total_members}</strong></div>
                          <div className="preview-row"><span>Duration</span><strong>{selectedChit.duration_months} months</strong></div>
                          <div className="preview-row"><span>Due Date</span><strong>Day {selectedChit.monthly_due_date}</strong></div>
                          <div className="preview-row"><span>{selectedChit.block_fines?'Fines begin':'Grace Period'}</span><strong>{selectedChit.block_fines?'Day 16':`${selectedChit.grace_period_days} days`}</strong></div>
                          <div className="preview-row"><span>Payments Recorded</span><strong>{selectedChit.payment_count}</strong></div>
                          <div className="preview-row"><span>On-time / Late</span><strong>{selectedChit.on_time_payments} / {selectedChit.late_payments}</strong></div>
                          <div className="preview-row"><span>Defaulters</span><strong>{selectedChit.defaulter_count}</strong></div>
                          <div className="preview-row"><span>Auctions Open / Completed</span><strong>{selectedChit.open_auction_count} / {selectedChit.completed_auction_count}</strong></div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Stats Block */}
            <div className="stats-grid">
              <div className="stat-card accent" onClick={() => navigate("/wallet")} style={{ cursor: "pointer" }}>
                <span className="stat-label">Admin Wallet Balance</span>
                <span className="stat-value" style={{ color: "var(--accent)" }}>
                  ₹{wallet ? Number(wallet.balance).toLocaleString("en-IN", { minimumFractionDigits: 2 }) : "0.00"}
                </span>
                <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.25rem" }}>
                  Includes commissions credited to your wallet
                </span>
              </div>

              <div className="stat-card primary">
                <span className="stat-label">Total Chit Groups</span>
                <span className="stat-value">{dashboard.totals.totalChits}</span>
                <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.25rem" }}>
                  Managed chit schemes
                </span>
              </div>

              <div className="stat-card success">
                <span className="stat-label">Enrolled Members</span>
                <span className="stat-value" style={{ color: "var(--success)" }}>
                  {dashboard.totals.totalMembers}
                </span>
                <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.25rem" }}>
                  Active participants
                </span>
              </div>

              <div className="stat-card danger">
                <span className="stat-label">Defaulter Streaks</span>
                <span className="stat-value" style={{ color: "var(--danger)" }}>
                  {dashboard.totals.totalDefaulters}
                </span>
                <span style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.25rem" }}>
                  Members with missed installments
                </span>
              </div>
            </div>

            {/* Managed Chits Table */}
            <div className="glass-card mb-8">
              <h2 className="mb-4">Organized Chit Groups</h2>
              {dashboard.chits.length === 0 ? (
                <div className="text-center" style={{ padding: "3rem 0" }}>
                  <p style={{ color: "var(--text-muted)", marginBottom: "1.5rem" }}>No chit groups created yet.</p>
                  <button className="btn btn-primary" onClick={() => navigate("/create-chit")}>Launch First Group</button>
                </div>
              ) : (
                <div className="table-container" style={{ border: "none", margin: 0 }}>
                  <table className="modern-table">
                    <thead>
                      <tr>
                        <th>Chit ID</th>
                        <th>Chit Value</th>
                        <th>Monthly Installment</th>
                        <th>Members Joined</th>
                        <th>{t("Status")}</th>
                        <th>Active Defaulters</th>
                        <th className="text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dashboard.chits.map((chit) => (
                        <tr key={chit.chit_id}>
                          <td><code>#{chit.chit_id}</code></td>
                          <td>₹{Number(chit.chit_value).toLocaleString("en-IN")}</td>
                          <td>₹{Number(chit.monthly_installment).toLocaleString("en-IN")}</td>
                          <td>
                            <strong style={{ color: "var(--text-primary)" }}>{chit.joined_members}</strong>
                            <span style={{ color: "var(--text-muted)" }}> / {chit.total_members}</span>
                          </td>
                          <td>
                            <span className={`badge ${getChitStatusBadgeClass(chit.status)}`}>
                              {groupStatus(chit)}
                            </span>
                          </td>
                          <td style={{ color: chit.defaulter_count > 0 ? "var(--danger)" : "var(--text-muted)" }}>
                            {chit.defaulter_count} flagged
                          </td>
                          <td className="text-right">
                            <button
                              className="btn btn-secondary"
                              style={{ padding: "0.4rem 0.8rem", fontSize: "0.8rem" }}
                              onClick={() => navigate(`/chits/${chit.chit_id}`)}
                            >
                              View Details
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Split layout: Defaulters & Open Auctions */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "2rem" }}>
              
              {/* Defaulter Alerts */}
              <div className="glass-card">
                <h2 className="mb-4" style={{ color: "var(--danger)" }}>Defaulter Escalation Center</h2>
                {dashboard.defaulters.length === 0 ? (
                  <div className="text-center" style={{ padding: "2.5rem 0" }}>
                    <p style={{ color: "var(--text-muted)" }}>No members currently meet the overdue-default threshold.</p>
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
                    {dashboard.defaulters.map((member) => (
                      <div
                        key={`${member.chit_id}-${member.member_id}`}
                        className="alert alert-danger"
                        style={{ margin: 0, padding: "1rem", display: "flex", justifyContent: "space-between", alignItems: "center" }}
                      >
                        <div>
                          <strong style={{ color: "#fff" }}>{member.name}</strong> ({member.phone})
                          <p style={{ fontSize: "0.8rem", color: "#fecaca", marginTop: "0.25rem" }}>
                            Chit Group: <strong>#{member.chit_id}</strong>
                          </p>
                        </div>
                        <div style={{ textAlign: "right" }}>
                          <span className="badge badge-danger" style={{ display: "block", marginBottom: "0.25rem" }}>{member.unpaid_streak} Months Unpaid</span>
                          <button
                            className="btn btn-secondary"
                            style={{ padding: "0.25rem 0.5rem", fontSize: "0.75rem" }}
                            disabled={resetLoading}
                            onClick={() => handleAdminResetPassword(member.member_id, member.name)}
                          >
                            Reset Password
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Open Auctions queue */}
              <div className="glass-card">
                <h2 className="mb-4">Active & Open Auctions</h2>
                {dashboard.open_auctions.length === 0 ? (
                  <div className="text-center" style={{ padding: "2.5rem 0" }}>
                    <p style={{ color: "var(--text-muted)" }}>No live bidding rounds are currently active.</p>
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
                    {dashboard.open_auctions.map((auction) => (
                      <div
                        key={auction.auction_id}
                        className="glass-card live-auction-card"
                        style={{ padding: "1rem", margin: 0, background: "rgba(10, 15, 30, 0.3)", display: "flex", justifyContent: "space-between", alignItems: "center" }}
                      >
                        <div>
                          <span className="badge badge-warning" style={{ marginBottom: "0.5rem" }}>Bidding Active</span>
                          <p style={{ fontSize: "0.9rem" }}>
                            Auction <strong>#{auction.auction_id}</strong> | Chit <strong>#{auction.chit_id}</strong>
                          </p>
                          <p style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
                            Installment Month: <strong>#{auction.installment_number}</strong>
                          </p>
                        </div>
                        <button
                          className="btn btn-primary"
                          style={{ padding: "0.5rem 1rem", fontSize: "0.8rem" }}
                          onClick={() => navigate("/auctions")}
                        >
                          Go to Live Panel
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default AdminDashboard;
