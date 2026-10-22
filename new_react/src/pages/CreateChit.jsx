import FinePolicyEditor from "../components/FinePolicyEditor";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import MemberVerificationLookup from "../components/MemberVerificationLookup";
import { useLanguage } from '../languageContext';
import {
  createWizardChit,
  updateWizardChit,
  saveMonthlyRules,
  configureMemberSlots,
  getFinancialSimulationPreview,
  activateChit,
} from "../api/chitApi";
import { getRole } from "../utils/authStorage";
import { commissionAmount, MAX_WIZARD_MONTHS, money, previewFixedSchedule, validCount } from "../utils/wizardFinance";

function CreateChit() {
  const {t}=useLanguage();
  const navigate = useNavigate();

  // Wizard Step Control (1 to 5)
  const [currentStep, setCurrentStep] = useState(1);
  const [createdChitId, setCreatedChitId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});

  // Step 1 & 2: Basic Chit Form
  const [form, setForm] = useState({
    group_name: "",
    chat_name: '',
    type: "FIXED", // AUCTION or FIXED (non-auction)
    chit_format: "CF2", // AUCTION, CF1, or CF2
    chit_value: "100000",
    start_date: new Date().toISOString().split("T")[0],
    duration_months: "10",
    total_members: "10",
    monthly_due_date: 15,
    fine_policy: { blocks: [{days:5,amount:100},{days:5,amount:200},{days:6,amount:300}], monthly_amount:500 },
    grace_period_days: 0,
    description: "",
    admin_commission_rate: 0.05,
    admin_commission_type: "PERCENTAGE",
    admin_commission_value: "5",
    commission_model: "MONTHLY_DEDUCTED",
    late_fee_rate: 0.02,
    monthly_installment: "10000",
    post_availing_installment: "10000",
    // Auction specific
    auction_method: "HIGHEST_DISCOUNT",
    max_discount_allowed: "30000",
    min_bid_amount: "5000",
    auction_start_time: "10:00",
    auction_end_time: "18:00",
    commission_payout_timing: "MONTHLY",
  });

  // Step 3: Month-wise Rules State (for Auction Chits)
  const [monthlyRules, setMonthlyRules] = useState([]);

  // Step 4: Fixed Slots (Month 1..N) or Auction Invites
  const [slots, setSlots] = useState([]);
  const [auctionInvites, setAuctionInvites] = useState([]);

  // Step 5: Simulation Data
  const [simulationData, setSimulationData] = useState(null);

  // Derive initial rules & slots when total_members or duration_months changes
  const monthlyCommission = commissionAmount(form);
  const liveSimulation = previewFixedSchedule(form, monthlyRules);
  const getCf1StartingPayout = (chitVal = form.chit_value, fee = monthlyCommission) =>
    Math.max(0, Number(chitVal || 0) - Number(fee || 0));

  const getCf1MonthlyPayoutIncrease = (
    defaultInstallment = form.monthly_installment,
    postAvailingInstallment = form.post_availing_installment
  ) => Math.max(0, Number(postAvailingInstallment || 0) - Number(defaultInstallment || 0));

  const buildMonthlyRules = (
    duration,
    chitVal,
    defaultInstallment,
    format = form.chit_format,
    postAvailingInstallment = form.post_availing_installment,
    fee = monthlyCommission
  ) => {
    const dur = validCount(duration) ? Number(duration) : 0;
    const val = Number(chitVal) || 0;
    const baseInst = Number(defaultInstallment) || 0;
    const startingPayout = getCf1StartingPayout(val, fee);
    const monthlyPayoutIncrease = getCf1MonthlyPayoutIncrease(baseInst, postAvailingInstallment);

    const rules = [];
    for (let m = 1; m <= dur; m++) {
      rules.push({
        month_number: m,
        payout_amount: (format === "CF1" ? startingPayout + (m - 1) * monthlyPayoutIncrease : val).toFixed(2),
        fixed_installment_amount: baseInst.toFixed(2),
        winner_pays_amount: baseInst.toFixed(2),
        non_winner_pays_amount: (baseInst * 0.9).toFixed(2),
        min_discount: (val * 0.05).toFixed(2),
        max_discount: (val * 0.3).toFixed(2),
      });
    }

    return rules;
  };

  const initRulesAndSlots = (
    duration,
    members,
    chitVal,
    defaultInstallment = form.monthly_installment,
    format = form.chit_format,
    postAvailingInstallment = form.post_availing_installment,
    fee = monthlyCommission,
    changedField = ""
  ) => {
    const dur = validCount(duration) ? Number(duration) : 0;
    const mem = validCount(members) ? Number(members) : 0;
    setMonthlyRules((previous) => buildMonthlyRules(dur, chitVal, defaultInstallment, format, postAvailingInstallment, fee)
      .map((rule, index) => {
        const old = previous[index];
        if (!old || changedField === "chit_format") return rule;
        return {
          ...rule,
          ...(changedField === "admin_commission_type" ? { payout_amount: old.payout_amount } : {}),
          ...(format === "CF2" && changedField !== "monthly_installment"
            ? { fixed_installment_amount: old.fixed_installment_amount } : {}),
        };
      }));

    // Slots
    const newSlots = [];
    for (let m = 1; m <= mem; m++) {
      newSlots.push({
        assigned_month: m,
        member_name: "",
        invitee_phone: "",
        invitee_email: "",
      });
    }
    setSlots((previous) => newSlots.map((slot, index) => previous[index] || slot));

    const newInvites = [];
    for (let i = 1; i <= mem; i++) {
      newInvites.push({
        member_name: "",
        invitee_phone: "",
        invitee_email: "",
      });
    }
    setAuctionInvites((previous) => newInvites.map((invite, index) => previous[index] || invite));
    setSimulationData(null);
  };

  const handleFormChange = (e) => {
    const { name, value } = e.target;
    const updated = { ...form, [name]: value };
    if (name === "admin_commission_type") {
      updated.admin_commission_value = value === "AMOUNT"
        ? monthlyCommission.toFixed(2)
        : Number(form.chit_value) > 0 ? String(Number((monthlyCommission / Number(form.chit_value) * 100).toFixed(8))) : "0";
    }
      if (
        name === "duration_months" ||
        name === "total_members" ||
        name === "chit_value" ||
        name === "type" ||
        name === "chit_format" ||
        name === "monthly_installment" ||
        name === "post_availing_installment" ||
        name === "admin_commission_value" ||
        name === "admin_commission_type"
      ) {
        initRulesAndSlots(
          name === "duration_months" ? value : updated.duration_months,
          name === "total_members" ? value : updated.total_members,
          name === "chit_value" ? value : updated.chit_value,
          name === "monthly_installment" ? value : updated.monthly_installment,
          name === "chit_format" ? value : updated.chit_format,
          name === "post_availing_installment" ? value : updated.post_availing_installment,
          commissionAmount(updated),
          name
        );
      }
    setForm(updated);
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: "" }));
  };

  // --- Step 1 Navigation ---
  const handleSelectType = (selectedType, selectedFormat) => {
    const nextFormat = selectedType === "AUCTION" ? "AUCTION" : selectedFormat || "CF2";
    setForm((prev) => ({ ...prev, type: selectedType, chit_format: nextFormat }));
    initRulesAndSlots(
      form.duration_months,
      form.total_members,
      form.chit_value,
      form.monthly_installment,
      nextFormat,
      form.post_availing_installment,
      monthlyCommission,
      nextFormat !== form.chit_format ? "chit_format" : "admin_commission_type"
    );
    setCurrentStep(2);
  };

  // --- Step 2 Validation & Creation ---
  const handleStep2Submit = async (e) => {
    e.preventDefault();
    const newErrors = {};
    if (!form.group_name.trim()) newErrors.group_name = "Group Name is required";
    if (!Number.isFinite(Number(form.chit_value)) || Number(form.chit_value) <= 0) newErrors.chit_value = "A positive chit value is required.";
    if (!validCount(form.duration_months)) newErrors.duration_months = `Enter a whole number from 1 to ${MAX_WIZARD_MONTHS}.`;
    if (!validCount(form.total_members)) newErrors.total_members = `Enter a whole number from 1 to ${MAX_WIZARD_MONTHS}.`;
    if (!form.start_date) newErrors.start_date = "Start Date is required";
    if (form.type === "FIXED" && Number(form.duration_months) !== Number(form.total_members)) {
      newErrors.total_members = "For non-auction chits, members and months must be the same.";
    }
    if (form.type === "FIXED" && (!Number.isFinite(Number(form.monthly_installment)) || Number(form.monthly_installment) <= 0)) {
      newErrors.monthly_installment = "Default installment is required.";
    }
    if (form.type === "FIXED" && (!Number.isFinite(Number(form.post_availing_installment)) || Number(form.post_availing_installment) <= 0)) {
      newErrors.post_availing_installment = "Post-availing installment is required.";
    }
    if (form.type === "FIXED" && (form.admin_commission_value === "" ||
      !Number.isFinite(Number(form.admin_commission_value)) || Number(form.admin_commission_value) < 0 ||
      (form.admin_commission_type === "AMOUNT" && Math.abs(Number(form.admin_commission_value) * 100 - Math.round(Number(form.admin_commission_value) * 100)) > 0.000001))) {
      newErrors.admin_commission_value = "Enter a valid commission, or 0 for no commission. Rupee amounts allow two decimal places.";
    }
    if (form.type === "FIXED" && monthlyCommission >= Number(form.chit_value)) {
      newErrors.admin_commission_value = "Monthly commission must be less than total chit value (below 100%).";
    }
    if (
      form.type === "FIXED" &&
      form.chit_format === "CF1" &&
      Number(form.post_availing_installment) < Number(form.monthly_installment)
    ) {
      newErrors.post_availing_installment = "B installment should be greater than or equal to A installment.";
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    setLoading(true);
    try {
      const payload = { ...form, admin_commission_amount: monthlyCommission };
      const res = createdChitId ? await updateWizardChit(createdChitId, payload) : await createWizardChit(payload);
      setCreatedChitId(res.chit_id || createdChitId);
      setSimulationData(null);
      setErrors({});
      setCurrentStep(3);
    } catch (err) {
      setErrors({ submit: [err.response?.data?.message || "Failed to save basic chit draft.", ...(err.response?.data?.errors || [])].join(" ") });
    } finally {
      setLoading(false);
    }
  };

  // --- Step 3 Rules Save ---
  const handleStep3Submit = async (e) => {
    e.preventDefault();
    if (!createdChitId) return;
    if (liveSimulation && !liveSimulation.isValid) return;

    setLoading(true);
    try {
      await saveMonthlyRules(createdChitId, monthlyRules);
      setErrors({});
      setCurrentStep(4);
    } catch (err) {
      setErrors({ submit: [err.response?.data?.message || "Failed to save monthly rules.", ...(err.response?.data?.errors || [])].join(" ") });
    } finally {
      setLoading(false);
    }
  };

  const handleRuleChange = (index, field, value) => {
    setMonthlyRules((prev) => prev.map((rule, row) => row === index ? { ...rule, [field]: value } : rule));
    setSimulationData(null);
    setErrors({});
  };

  // --- Step 4 Slots / Invites Save ---
  const handleSlotChange = (index, field, value) => {
    setSlots((prev) => {
      const updated = [...prev];
      updated[index][field] = value;
      return updated;
    });
  };

  const handleAuctionInviteChange = (index, field, value) => {
    setAuctionInvites((prev) => {
      const updated = [...prev];
      updated[index][field] = value;
      return updated;
    });
  };

  const handleStep4Submit = async (e) => {
    e.preventDefault();
    if (!createdChitId) return;

    if (getRole() !== "ADMIN") {
      alert(
        "Your admin session changed in this browser. Please log in as admin again, or use a separate browser/incognito window for member testing."
      );
      navigate("/");
      return;
    }

    setLoading(true);
    try {
      const payload = form.type === "FIXED" ? { slots } : { invitees: auctionInvites };
      await configureMemberSlots(createdChitId, payload);

      // Fetch Step 5 simulation preview
      const simRes = await getFinancialSimulationPreview(createdChitId);
      setSimulationData(simRes.simulation);
      setCurrentStep(5);
    } catch (err) {
      const message = err.response?.data?.message || "Failed to save member configuration.";
      if (err.response?.status === 403 && message.includes("ADMIN role required")) {
        alert(
          "Your browser is no longer using the admin login. Log in as admin again, and use a separate browser/incognito window when testing member accounts."
        );
        navigate("/");
      } else {
        alert(message);
      }
    } finally {
      setLoading(false);
    }
  };

  // --- Step 5 Final Activation ---
  const handleActivateChit = async () => {
    if (!createdChitId) return;
    if (form.type === "FIXED" && simulationData?.isValid !== true) return;
    setLoading(true);
    try {
      await activateChit(createdChitId);
      alert("🎉 Chit Group Activated Successfully!");
      navigate("/admin");
    } catch (err) {
      if (err.response?.data?.simulation) setSimulationData(err.response.data.simulation);
      setErrors({ submit: [err.response?.data?.message || "Failed to activate chit group.", ...(err.response?.data?.errors || [])].join(" ") });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="chit-wizard">
      {/* Top Navbar */}
      <nav className="navbar">
        <div className="nav-brand">🪙 Smart Chit Fund Wizard</div>
        <div className="nav-links">
          <button className="btn btn-secondary" onClick={() => navigate("/admin")}>
            Exit Wizard
          </button>
        </div>
      </nav>

      <div className="glass-container" style={{ maxWidth: "1280px", margin: "2rem auto" }}>
        {/* Step Indicator Header */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            marginBottom: "2rem",
            background: "rgba(255,255,255,0.03)",
            padding: "1rem",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--panel-border)",
          }}
        >
          {[
            "1. Select Type",
            "2. Basic Information",
            "3. Format Rules",
            "4. Positions",
            "5. Preview & Approval",
          ].map((label, idx) => {
            const stepNum = idx + 1;
            const active = currentStep === stepNum;
            const completed = currentStep > stepNum;
            return (
              <div
                key={label}
                style={{
                  textAlign: "center",
                  flex: 1,
                  color: active
                    ? "var(--primary-light)"
                    : completed
                    ? "var(--success)"
                    : "var(--text-secondary)",
                  fontWeight: active ? "700" : "500",
                  fontSize: "0.85rem",
                  borderBottom: active ? "2px solid var(--primary-light)" : "2px solid transparent",
                  paddingBottom: "0.5rem",
                }}
              >
                {completed ? "✓ " : `${stepNum}. `} {label.split(". ")[1]}
              </div>
            );
          })}
        </div>

        {errors.submit && <div className="alert alert-danger" role="alert">{errors.submit}</div>}

        {/* STEP 1: Select Chit Type */}
        {currentStep === 1 && (
          <div className="glass-card">
            <h1 className="form-title" style={{ textAlign: "center", marginBottom: "0.5rem" }}>
              Step 1: Select Chit Type
            </h1>
            <p style={{ textAlign: "center", color: "var(--text-secondary)", marginBottom: "2rem" }}>
              Choose the operational model for this Chit Group. The remaining screens will adjust dynamically.
            </p>

            <div className="grid-2" style={{ gap: "1.5rem" }}>
              <div
                className="glass-card card-interactive"
                style={{
                  border: form.type === "AUCTION" ? "2px solid var(--primary-light)" : "1px solid var(--panel-border)",
                  cursor: "pointer",
                  padding: "1.5rem",
                  textAlign: "center",
                }}
                onClick={() => handleSelectType("AUCTION", "AUCTION")}
              >
                <div style={{ fontSize: "2.5rem", marginBottom: "1rem" }}>⚖️</div>
                <h3 style={{ fontSize: "1.25rem", marginBottom: "0.5rem", color: "var(--primary-light)" }}>
                  Auction Chit
                </h3>
                <p style={{ fontSize: "0.9rem", color: "var(--text-secondary)", lineHeight: "1.5" }}>
                  Members participate in a bidding/discount process. The winner and payout are decided through the auction flow.
                </p>
                <button className="btn btn-primary" style={{ marginTop: "1rem", width: "100%" }}>
                  Select Auction
                </button>
              </div>

              <div className="glass-card" style={{ padding: "1.5rem" }}>
                <div style={{ fontSize: "2.5rem", marginBottom: "1rem", textAlign: "center" }}>📅</div>
                <h3 style={{ fontSize: "1.25rem", marginBottom: "0.5rem", color: "var(--primary-light)", textAlign: "center" }}>
                  Non-Auction Chit
                </h3>
                <p style={{ fontSize: "0.9rem", color: "var(--text-secondary)", lineHeight: "1.5", textAlign: "center", marginBottom: "1rem" }}>
                  No bidding. Admin fixes payout months and sends invites for specific positions.
                </p>
                <div className="grid-2" style={{ gap: "0.75rem" }}>
                  <button
                    className="btn btn-primary"
                    type="button"
                    onClick={() => handleSelectType("FIXED", "CF1")}
                  >
                    Select CF1
                  </button>
                  <button
                    className="btn btn-primary"
                    type="button"
                    onClick={() => handleSelectType("FIXED", "CF2")}
                  >
                    Select CF2
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* STEP 2: Basic Information */}
        {currentStep === 2 && (
          <div className="glass-card">
            <h2 className="form-title" style={{ textAlign: "center", marginBottom: "0.5rem" }}>
              Step 2: Basic Chit Information ({form.type === "AUCTION" ? "Auction Chit" : `Non-Auction ${form.chit_format}`})
            </h2>
            <p style={{ textAlign: "center", color: "var(--text-secondary)", marginBottom: "1.5rem" }}>
              Configure the basic terms. The chit will remain in Draft status until the schedule and member positions are completed.
            </p>

            <form onSubmit={handleStep2Submit}>
              <div className="form-group">
                <label className="form-label">Chit Group Name</label>
                <input
                  name="group_name"
                  type="text"
                  className="form-input"
                  placeholder="e.g. Executive Savings Circle 2026"
                  value={form.group_name}
                  onChange={handleFormChange}
                />
                {errors.group_name && <span style={{ color: "var(--danger)", fontSize: "0.8rem" }}>{errors.group_name}</span>}
                <label className="form-label" htmlFor="chat-name">{t('Chat name (optional)')}</label>
                <input id="chat-name" className="form-input" maxLength={120} value={form.chat_name} onChange={e=>setForm({...form,chat_name:e.target.value})} placeholder={form.group_name}/>
                <small>{t('Defaults to the chit group name.')}</small>
              </div>

              <div className="grid-3" style={{ gap: "1rem" }}>
                <div className="form-group">
                  <label className="form-label">Total Chit Value (₹){form.type === "FIXED" && form.chit_format === "CF2" ? " / Gross Payout" : ""}</label>
                  <input
                    name="chit_value"
                    type="number"
                    min="0.01"
                    step="0.01"
                    className="form-input"
                    value={form.chit_value}
                    onChange={handleFormChange}
                  />
                  {errors.chit_value && <span style={{ color: "var(--danger)", fontSize: "0.8rem" }}>{errors.chit_value}</span>}
                </div>

                <div className="form-group">
                  <label className="form-label">Duration (Months)</label>
                  <input
                    name="duration_months"
                    type="number"
                    min="1"
                    max={MAX_WIZARD_MONTHS}
                    step="1"
                    className="form-input"
                    value={form.duration_months}
                    onChange={handleFormChange}
                  />
                  {errors.duration_months && <span style={{ color: "var(--danger)", fontSize: "0.8rem" }}>{errors.duration_months}</span>}
                </div>

                <div className="form-group">
                  <label className="form-label">Total Members</label>
                  <input
                    name="total_members"
                    type="number"
                    min="1"
                    max={MAX_WIZARD_MONTHS}
                    step="1"
                    className="form-input"
                    value={form.total_members}
                    onChange={handleFormChange}
                  />
                  {errors.total_members && <span style={{ color: "var(--danger)", fontSize: "0.8rem" }}>{errors.total_members}</span>}
                </div>
              </div>

              {form.type === "FIXED" && (
                <div className="form-group" style={{ marginTop: "1rem" }}>
                  <label htmlFor="monthly-admin-commission" className="form-label">Monthly Admin Commission</label>
                  <div style={{ display: "flex", gap: "0.5rem", maxWidth: "360px" }}>
                    <input
                      id="monthly-admin-commission"
                      name="admin_commission_value"
                      type="number"
                      min="0"
                      step={form.admin_commission_type === "PERCENTAGE" ? "any" : "0.01"}
                      required
                      className="form-input"
                      value={form.admin_commission_value}
                      onChange={handleFormChange}
                    />
                    <select name="admin_commission_type" aria-label="Commission entry type" className="form-input"
                      style={{ width: "88px", flexShrink: 0 }} value={form.admin_commission_type} onChange={handleFormChange}>
                      <option value="PERCENTAGE">%</option>
                      <option value="AMOUNT">₹</option>
                    </select>
                  </div>
                  <p style={{ color: "var(--text-secondary)", fontSize: "0.85rem", marginTop: "0.5rem" }} aria-live="polite">
                    {form.admin_commission_type === "PERCENTAGE" ? `${form.admin_commission_value || 0}% of ${money(form.chit_value)} = ` : ""}
                    <strong>{money(monthlyCommission)} each month</strong>{form.chit_format === "CF2" ? ", paid from opening reserve when affordable. Month 1 commission is deferred; member payouts stay whole." : ", deducted from the recipient’s gross payout."}
                  </p>
                  {errors.admin_commission_value && <span style={{ color: "var(--danger)", fontSize: "0.8rem" }}>{errors.admin_commission_value}</span>}
                </div>
              )}

              {form.type === "FIXED" && form.chit_format === "CF1" && (
              <div className="grid-3" style={{ gap: "1rem", marginTop: "1rem" }}>
                  <div className="form-group">
                    <label className="form-label">Starting Payout After Commission (₹)</label>
                    <input
                      type="number"
                      className="form-input"
                      value={getCf1StartingPayout().toFixed(2)}
                      disabled
                    />
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.8rem" }}>
                      Total chit value minus admin commission.
                    </span>
                  </div>

                  <div className="form-group">
                    <label className="form-label">A Installment Before Availing (₹)</label>
                    <input
                      name="monthly_installment"
                      type="number"
                      className="form-input"
                      value={form.monthly_installment}
                      onChange={handleFormChange}
                    />
                    {errors.monthly_installment && <span style={{ color: "var(--danger)", fontSize: "0.8rem" }}>{errors.monthly_installment}</span>}
                  </div>

                  <div className="form-group">
                    <label className="form-label">B Installment After Availing (₹)</label>
                    <input
                      name="post_availing_installment"
                      type="number"
                      className="form-input"
                      value={form.post_availing_installment}
                      onChange={handleFormChange}
                    />
                    {errors.post_availing_installment && <span style={{ color: "var(--danger)", fontSize: "0.8rem" }}>{errors.post_availing_installment}</span>}
                  </div>
                </div>
              )}

              {form.type === "FIXED" && form.chit_format === "CF2" && (
                <div className="grid-2" style={{ gap: "1rem", marginTop: "1rem" }}>
                  <div className="form-group">
                    <label className="form-label">Net Payout Received by Each Member (₹)</label>
                    <input
                      type="number"
                      className="form-input"
                      value={Number(form.chit_value || 0).toFixed(2)}
                      disabled
                    />
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.8rem" }}>
                      Full chit value {money(form.chit_value)}. Commission is paid separately from reserve.
                    </span>
                  </div>

                  <div className="form-group">
                    <label className="form-label">Starting Default Installment (₹)</label>
                    <input
                      name="monthly_installment"
                      type="number"
                      className="form-input"
                      value={form.monthly_installment}
                      onChange={handleFormChange}
                    />
                    {errors.monthly_installment && <span style={{ color: "var(--danger)", fontSize: "0.8rem" }}>{errors.monthly_installment}</span>}
                  </div>

                  <div className="form-group">
                    <label className="form-label">Post-Availing Installment (₹)</label>
                    <input
                      name="post_availing_installment"
                      type="number"
                      className="form-input"
                      value={form.post_availing_installment}
                      onChange={handleFormChange}
                    />
                    {errors.post_availing_installment && <span style={{ color: "var(--danger)", fontSize: "0.8rem" }}>{errors.post_availing_installment}</span>}
                  </div>
                </div>
              )}

              <FinePolicyEditor value={form.fine_policy} onChange={fine_policy=>setForm(current=>({...current,fine_policy}))} />
              <div className="grid-3" style={{ gap: "1rem", marginTop: "1rem" }}>
                <div className="form-group">
                  <label className="form-label">Start Date</label>
                  <input
                    name="start_date"
                    type="date"
                    className="form-input"
                    value={form.start_date}
                    onChange={handleFormChange}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Monthly Due Date (1-28)</label>
                  <input
                    name="monthly_due_date" readOnly
                    type="number"
                    min="1" max="28"
                    className="form-input"
                    value={form.monthly_due_date}
                    onChange={handleFormChange}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">Grace Period (Days)</label>
                  <input
                    name="grace_period_days" readOnly
                    type="number"
                    min="0" max="15"
                    className="form-input"
                    value={form.grace_period_days}
                    onChange={handleFormChange}
                  />
                </div>
              </div>

              {form.type === "AUCTION" && (
                <div style={{ marginTop: "1.5rem", padding: "1rem", background: "rgba(255,255,255,0.02)", border: "1px solid var(--panel-border)", borderRadius: "var(--radius-md)" }}>
                  <h3 style={{ fontSize: "1rem", marginBottom: "1rem", color: "var(--primary-light)" }}>Auction Rules Configuration</h3>
                  <div className="grid-2" style={{ gap: "1rem" }}>
                    <div className="form-group">
                      <label className="form-label">Auction Bidding Method</label>
                      <select name="auction_method" className="form-input" value={form.auction_method} onChange={handleFormChange}>
                        <option value="HIGHEST_DISCOUNT">Highest Discount Wins</option>
                        <option value="LOWEST_BID">Lowest Bid Wins</option>
                        <option value="MANUAL_WINNER">Manual Winner Selection</option>
                        <option value="HYBRID">Hybrid Method</option>
                      </select>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Commission Collection Timing</label>
                      <select name="commission_payout_timing" className="form-input" value={form.commission_payout_timing} onChange={handleFormChange}>
                        <option value="MONTHLY">Deduct Monthly (Recommended)</option>
                        <option value="ON_PAYOUT">Deduct at Payout Time</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid-4" style={{ gap: "1rem", marginTop: "1rem" }}>
                    <div className="form-group">
                      <label className="form-label">Max Discount (₹)</label>
                      <input name="max_discount_allowed" type="number" className="form-input" value={form.max_discount_allowed} onChange={handleFormChange} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Min Bid (₹)</label>
                      <input name="min_bid_amount" type="number" className="form-input" value={form.min_bid_amount} onChange={handleFormChange} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Auction Start Time</label>
                      <input name="auction_start_time" type="time" className="form-input" value={form.auction_start_time} onChange={handleFormChange} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Auction End Time</label>
                      <input name="auction_end_time" type="time" className="form-input" value={form.auction_end_time} onChange={handleFormChange} />
                    </div>
                  </div>
                </div>
              )}

              <div className="form-group" style={{ marginTop: "1rem" }}>
                <label className="form-label">Description / Special Terms (Optional)</label>
                <textarea name="description" className="form-input" rows="2" value={form.description} onChange={handleFormChange} />
              </div>

              <div className="btn-group" style={{ marginTop: "1.5rem" }}>
                <button type="button" className="btn btn-secondary" onClick={() => setCurrentStep(1)}>
                  Back
                </button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={loading}>
                  {loading ? "Saving Draft..." : "Proceed to Review Installments"}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* STEP 3: Configure Financial Rules Engine */}
        {currentStep === 3 && (
          <div className="glass-card">
            <h2 className="form-title" style={{ textAlign: "center", marginBottom: "0.5rem" }}>
              Step 3: {form.type === "AUCTION" ? "Auction Rules" : `${form.chit_format} Monthly Rules`}
            </h2>
            <p style={{ textAlign: "center", color: "var(--text-secondary)", marginBottom: "1.5rem" }}>
              {form.type === "AUCTION"
                ? "Configure month-wise winner/non-winner installment parameters for auction handling."
                : form.chit_format === "CF1"
                  ? "Payout starts at total chit value minus admin commission, then increases every month by the extra paid by already-availed members."
                  : "Enter each month’s installment before availing; it may decrease over time. Members switch to the fixed post-availing installment from the month AFTER their payout. The full chit value is paid to each member. Commission is paid from opening reserve when safe; all remaining money stays in reserve."}
            </p>

            <form onSubmit={handleStep3Submit}>
              {form.type === "FIXED" && (
                <div className={`alert ${liveSimulation?.isValid ? "alert-info" : "alert-danger"}`} role="status">
                  {liveSimulation?.isValid
                    ? (form.chit_format === "CF2" ? "All member payouts are funded. Monthly commission uses opening reserve; unpaid commission carries forward. All remaining funds stay in reserve until reviewed final settlement." : "All months are funded. Gross payout includes both the recipient’s net payout and the admin commission. Earlier surplus carries forward.")
                    : "This schedule cannot be activated. Collections must fund each member payout on time and cover the agreed commissions over the full term."}
                  {form.chit_format === 'CF2' && !liveSimulation?.isValid && <ul>{liveSimulation?.validationErrors.map(error => <li key={error}>{error}</li>)}</ul>}
                  <p style={{ marginTop: "0.5rem" }}>Monthly commission: <strong>{money(monthlyCommission)}</strong>. Changing basic financial terms recalculates default payouts; CF2 monthly installment edits are kept unless you change the starting installment.</p>
                </div>
              )}
              <div style={{ overflowX: "auto" }}>
                {form.type === "FIXED" && (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Month #</th>
                        <th>Before Availing (₹)</th>
                        <th>After Availing (₹)</th>
                        <th>Collection</th>
                        <th>Opening Balance</th>
                        <th>Gross Payout</th>
                        <th>Admin Commission</th>
                        <th>Net Member Payout (₹)</th>
                        <th>Closing Balance / Funding</th>
                      </tr>
                    </thead>
                    <tbody>
                      {monthlyRules.map((rule, idx) => {
                        const projection = liveSimulation.monthProjections[idx];
                        return <tr key={rule.month_number} style={projection.errors.length ? { background: "rgba(239,68,68,0.07)" } : {}}>
                          <td>{t("Month")} {rule.month_number}</td>
                          <td>
                            {form.chit_format === "CF2" ? <input
                              type="number" min="0.01" step="0.01" required
                              aria-label={`Month ${rule.month_number} installment before availing`}
                              className="form-input" style={{ padding: "0.4rem", minWidth: "130px" }}
                              value={rule.fixed_installment_amount}
                              onChange={(e) => handleRuleChange(idx, "fixed_installment_amount", e.target.value)}
                            /> : money(form.monthly_installment)}
                          </td>
                          <td>{money(form.post_availing_installment)}</td>
                          <td>{money(projection.expectedCollection)}<div style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>{projection.defaultMemberCount} before + {projection.postAvailingMemberCount} after</div></td>
                          <td>{money(projection.openingBalance)}</td>
                          <td>{money(projection.grossPayout)}</td>
                          <td>{money(projection.adminCommission)}{projection.commissionPending > 0 && <div>Pending: {money(projection.commissionPending)}</div>}</td>
                          <td>
                            {form.chit_format === "CF1" ? <input
                              type="number" min="0.01" step="0.01" required
                              aria-label={`Month ${rule.month_number} net member payout`}
                              className="form-input" style={{ padding: "0.4rem", minWidth: "130px" }}
                              value={rule.payout_amount}
                              onChange={(e) => handleRuleChange(idx, "payout_amount", e.target.value)}
                            /> : money(projection.payoutAmount)}
                          </td>
                          <td style={{ minWidth: "220px", color: projection.errors.length ? "var(--danger)" : "var(--success)" }}>
                            <strong>{money(projection.closingBalance)}</strong>
                            {projection.errors.map((error) => <div key={error} style={{ fontSize: "0.8rem", marginTop: "0.3rem" }}>{error}</div>)}
                          </td>
                        </tr>;
                      })}
                    </tbody>
                  </table>
                )}
                {form.type === "AUCTION" && (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Month #</th>
                        <th>Min Discount (₹)</th>
                        <th>Max Discount (₹)</th>
                        <th>Winner Pays (₹)</th>
                        <th>Non-Winner Pays (₹)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {monthlyRules.map((rule, idx) => (
                        <tr key={rule.month_number}>
                          <td>{t("Month")} {rule.month_number}</td>
                          <td>
                            <input
                              type="number"
                              className="form-input"
                              style={{ padding: "0.25rem 0.5rem", width: "100px" }}
                              value={rule.min_discount}
                              onChange={(e) => handleRuleChange(idx, "min_discount", e.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              className="form-input"
                              style={{ padding: "0.25rem 0.5rem", width: "100px" }}
                              value={rule.max_discount}
                              onChange={(e) => handleRuleChange(idx, "max_discount", e.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              className="form-input"
                              style={{ padding: "0.25rem 0.5rem", width: "110px" }}
                              value={rule.winner_pays_amount}
                              onChange={(e) => handleRuleChange(idx, "winner_pays_amount", e.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              className="form-input"
                              style={{ padding: "0.25rem 0.5rem", width: "110px" }}
                              value={rule.non_winner_pays_amount}
                              onChange={(e) => handleRuleChange(idx, "non_winner_pays_amount", e.target.value)}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="btn-group" style={{ marginTop: "1.5rem" }}>
                <button type="button" className="btn btn-secondary" onClick={() => setCurrentStep(2)}>
                  Back
                </button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={loading || (liveSimulation && !liveSimulation.isValid)}>
                  {loading ? "Saving Rules..." : "Proceed to Member Positions"}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* STEP 4: Configure Member Schedule & Invitations */}
        {currentStep === 4 && (
          <div className="glass-card">
            <h2 className="form-title" style={{ textAlign: "center", marginBottom: "0.5rem" }}>
              Step 4: Configure Member Schedule & Invites
            </h2>
            <p style={{ textAlign: "center", color: "var(--text-secondary)", marginBottom: "1.5rem" }}>
              {form.type === "FIXED"
                ? "Assign registered, verified members to payout slots. Leave a slot empty to reserve it without sending an invitation."
                : "Invite existing members who have completed Aadhaar and issued PAN verification."}
            </p>

            <form onSubmit={handleStep4Submit}>
              <div style={{ overflowX: "auto" }}>
                {form.type === "FIXED" ? (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Position / Payout Month</th>
                        <th>Member Name</th>
                        <th>Phone Number (Required for Invite)</th>
                        <th>Email (Optional)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {slots.map((slot, idx) => (
                        <tr key={slot.assigned_month}>
                          <td style={{ fontWeight: "700", color: "var(--primary-light)" }}>
                            Position {slot.assigned_month} / Month {slot.assigned_month}
                          </td>
                          <td>
                            <input
                              type="text"
                              className="form-input"
                              placeholder="e.g. Rahul Sharma"
                              value={slot.member_name}
                              onChange={(e) => handleSlotChange(idx, "member_name", e.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              type="text"
                              className="form-input"
                              placeholder="9876543210"
                              value={slot.invitee_phone}
                              onChange={(e) => handleSlotChange(idx, "invitee_phone", e.target.value)}
                            />
                            <MemberVerificationLookup phone={slot.invitee_phone} />
                          </td>
                          <td>
                            <input
                              type="email"
                              className="form-input"
                              placeholder="rahul@gmail.com"
                              value={slot.invitee_email}
                              onChange={(e) => handleSlotChange(idx, "invitee_email", e.target.value)}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Invitee #</th>
                        <th>Member Name</th>
                        <th>{t("Phone Number")}</th>
                        <th>{t("Email")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auctionInvites.map((inv, idx) => (
                        <tr key={idx}>
                          <td>{t("Member")} {idx + 1}</td>
                          <td>
                            <input
                              type="text"
                              className="form-input"
                              placeholder="Member Name"
                              value={inv.member_name}
                              onChange={(e) => handleAuctionInviteChange(idx, "member_name", e.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              type="text"
                              className="form-input"
                              placeholder="Phone"
                              value={inv.invitee_phone}
                              onChange={(e) => handleAuctionInviteChange(idx, "invitee_phone", e.target.value)}
                            />
                            <MemberVerificationLookup phone={inv.invitee_phone} />
                          </td>
                          <td>
                            <input
                              type="email"
                              className="form-input"
                              placeholder="Email"
                              value={inv.invitee_email}
                              onChange={(e) => handleAuctionInviteChange(idx, "invitee_email", e.target.value)}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="btn-group" style={{ marginTop: "1.5rem" }}>
                <button type="button" className="btn btn-secondary" onClick={() => setCurrentStep(3)}>
                  Back
                </button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={loading}>
                  {loading ? "Generating Invites..." : "Generate Preview"}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* STEP 5: Financial Simulation & Final Approval */}
        {currentStep === 5 && simulationData && (
          <div className="glass-card">
            <h2 className="form-title" style={{ textAlign: "center", marginBottom: "0.5rem" }}>
              Step 5: Pre-Activation Preview
            </h2>
            <p style={{ textAlign: "center", color: "var(--text-secondary)", marginBottom: "1.5rem" }}>
              Review the month-wise collections and payout schedule before activating.
            </p>

            <div className="grid-3" style={{ gap: "1rem", marginBottom: "1.5rem" }}>
              <div className="glass-card text-center" style={{ padding: "1rem" }}>
                <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>Total Chit Value</span>
                <h3 style={{ color: "var(--primary-light)", fontSize: "1.3rem" }}>
                  ₹{Number(simulationData.chitValue).toLocaleString("en-IN")}
                </h3>
              </div>

              <div className="glass-card text-center" style={{ padding: "1rem" }}>
                <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                  {simulationData.type === "FIXED" ? "Post-Availing Installment" : "Expected Admin Revenue"}
                </span>
                <h3 style={{ color: "var(--success)", fontSize: "1.3rem" }}>
                  ₹{Number(simulationData.type === "FIXED" ? simulationData.postAvailingInstallment : simulationData.totalAdminCommission).toLocaleString("en-IN")}
                </h3>
              </div>

              <div className="glass-card text-center" style={{ padding: "1rem" }}>
                <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>Total Member Collections</span>
                <h3 style={{ color: "var(--warning)", fontSize: "1.3rem" }}>
                  ₹{Number(simulationData.totalExpectedCollections).toLocaleString("en-IN")}
                </h3>
              </div>
            </div>

            {simulationData.type === "FIXED" && <>
              <div className="preview-row mb-4"><span>{form.chit_format === "CF2" ? "Monthly Commission from Reserve" : "Monthly Commission Deducted from Payout"}</span><strong>{money(simulationData.adminCommissionAmount)}</strong></div>
              <div className="preview-row mb-4"><span>Total Net Member Payouts / Total Admin Commission</span><strong>{money(simulationData.totalPayouts)} / {money(simulationData.totalAdminCommission)}</strong></div>
              {form.chit_format === "CF2" && <div className="preview-row mb-4"><span>Deferred Commission / Final Balance After Settlement</span><strong>{money(simulationData.pendingCommissionAtSettlement)} / {money(simulationData.endingBalance - simulationData.pendingCommissionAtSettlement)}</strong></div>}
              <div className="preview-row mb-4"><span>Group Balance After All Payouts</span><strong>{money(simulationData.endingBalance)}</strong></div>
              <div className={`alert ${simulationData.isValid ? "alert-info" : "alert-danger"}`} role="status">
                {simulationData.isValid ? (form.chit_format === "CF2" ? "Every member receives the full chit value. All remaining money stays in reserve, except monthly commissions. The final closing balance transfers only after transaction review and settlement." : "Every month is funded. Commission is included in the gross payout. Any remaining group funds stay in the group balance.")
                  : <><strong>Activation blocked: correct the funding schedule.</strong><ul>{simulationData.validationErrors?.map((error) => <li key={error}>{error}</li>)}</ul></>}
              </div>
            </>}

            <div style={{ overflowX: "auto" }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t("Month")}</th>
                    <th>Expected Collection</th>
                    <th>{simulationData.type === "FIXED" ? "Default Paying Members" : "Admin Commission"}</th>
                    <th>{simulationData.type === "FIXED" ? "Post-Availing Members" : "Winner Net Payout"}</th>
                    {simulationData.type === "FIXED" && (
                      <><th>Opening Balance</th><th>Gross Payout</th><th>Monthly Commission</th><th>Net Member Payout</th><th>Closing Balance</th></>
                    )}
                    {simulationData.type === "AUCTION" && <th>Est. Dividend / Member</th>}
                  </tr>
                </thead>
                <tbody>
                  {simulationData.monthProjections.map((p) => (
                    <tr key={p.monthNumber} style={p.shortfall > 0 ? { background: "rgba(239,68,68,0.08)" } : {}}>
                      <td>{t("Month")} {p.monthNumber}</td>
                      <td>₹{p.expectedCollection.toLocaleString("en-IN")}</td>
                      {simulationData.type === "FIXED" ? (
                        <>
                          <td>{p.defaultMemberCount} members at ₹{p.defaultInstallment.toLocaleString("en-IN")}</td>
                          <td>{p.postAvailingMemberCount} members at ₹{p.postAvailingInstallment.toLocaleString("en-IN")}</td>
                          <td>{money(p.openingBalance)}</td>
                          <td>{money(p.grossPayout)}</td>
                          <td>{money(p.adminCommission)}{p.commissionPending > 0 && <div>Pending: {money(p.commissionPending)}</div>}</td>
                          <td style={{ fontWeight: "700", color: "var(--success)" }}>
                            ₹{p.payoutAmount.toLocaleString("en-IN")}
                          </td>
                          <td style={{ color: p.shortfall > 0 ? "var(--danger)" : "var(--success)" }}>{money(p.closingBalance)}{p.shortfall > 0 && <div>Shortfall: {money(p.shortfall)}</div>}</td>
                        </>
                      ) : (
                        <>
                          <td>₹{p.adminCommission.toLocaleString("en-IN")}</td>
                          <td style={{ fontWeight: "700", color: "var(--success)" }}>
                            ₹{p.payoutAmount.toLocaleString("en-IN")}
                          </td>
                        </>
                      )}
                      {simulationData.type === "AUCTION" && (
                        <td style={{ color: "var(--warning)" }}>₹{p.estimatedDividend.toLocaleString("en-IN")}</td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="btn-group" style={{ marginTop: "2rem" }}>
              <button type="button" className="btn btn-secondary" onClick={() => setCurrentStep(4)}>
                Back
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 2, background: "var(--success)", borderColor: "var(--success)" }}
                disabled={loading || (form.type === "FIXED" && simulationData.isValid !== true)}
                onClick={handleActivateChit}
              >
                {loading ? "Activating..." : "Approve Preview & Activate Chit Group"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default CreateChit;
