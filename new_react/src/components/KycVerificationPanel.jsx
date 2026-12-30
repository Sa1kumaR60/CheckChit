import { useState } from "react";
import { initiateKyc } from "../api/profileApi";
import { useNavigate } from 'react-router-dom';

export default function KycVerificationPanel({ kyc, history = [] }) {
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const simulated = kyc?.mode === "SIMULATED";
  const start = async () => {
    setStarting(true);
    setError("");
    try {
      const result = await initiateKyc();
      if (result.mode === 'SIMULATED') {
        const target = new URL(result.redirectUrl, window.location.origin);
        const state = target.searchParams.get('state');
        if (target.pathname !== '/kyc/simulator' || !state || state.length > 2048) {
          throw new Error('Invalid simulation link. Please start a new session.');
        }
        // The API may use the desktop frontend origin. Stay inside this app's
        // router so native in-memory authentication survives the simulation.
        navigate(`/kyc/simulator?${new URLSearchParams({ state })}`);
      } else {
        window.location.assign(result.redirectUrl);
      }
    } catch (error) {
      setError(error.response?.data?.message || error.message || "Unable to start verification.");
      setStarting(false);
    }
  };
  return (
    <section className="glass-card">
      <h2 className="mb-4">KYC identity verification</h2>
      {simulated && <div className="alert alert-warning" role="status">
        <strong>Local simulator — fictional identities only.</strong> No real DigiLocker login, OTP, Aadhaar or PAN is used.
        Passing this simulation enables development testing only.
      </div>}
      <p>Both Aadhaar identity evidence and an issued PAN document are required. Admins and members complete the same process.</p>
      <div className={`alert ${kyc?.eligible ? "alert-success" : "alert-warning"}`} role="status">
        <strong>{kyc?.simulated ? "Simulation passed" : kyc?.eligible ? "Verified through DigiLocker" : kyc?.status === "IN_PROGRESS" ? "Verification in progress" : "Not verified"}</strong>
        {kyc?.message && <p>{kyc.message}</p>}
      </div>
      {kyc?.eligible && <dl>
        <dt>Verified legal name</dt><dd>{kyc.legalName}</dd>
        <dt>Aadhaar evidence</dt><dd>Checked {kyc.aadhaarMasked ? `(${kyc.aadhaarMasked})` : ""}</dd>
        <dt>Issued PAN document</dt><dd>Checked ({kyc.panMasked})</dd>
        <dt>{simulated ? "Simulation completed" : "Verified on"}</dt><dd>{new Date(kyc.verifiedAt).toLocaleString("en-IN")}</dd>
      </dl>}
      {!kyc?.eligible && <>
        {kyc?.configuration?.available === false && <p className="alert alert-warning">Live DigiLocker access is not configured. Verification will become available after approved integration access is activated.</p>}
        <p>{simulated ? "Choose a fictional identity and a test outcome on the next screen." : "You will sign in and consent on DigiLocker's official page. Your password and OTP stay with DigiLocker."}</p>
        {error && <div className="alert alert-danger" role="alert">{error}</div>}
        <button className="btn btn-primary" onClick={start} disabled={starting || kyc?.configuration?.available === false}>
          {starting ? "Starting verification…" : simulated ? "Start local KYC simulation" : kyc?.status === "IN_PROGRESS" ? "Start a new DigiLocker session" : "Verify with DigiLocker"}
        </button>
        {kyc?.status === "IN_PROGRESS" && <p>Starting again replaces the previous session. Sessions expire after five minutes.</p>}
      </>}
      <p style={{ marginTop: "1rem", color: "var(--text-muted)" }}>Your profile name remains editable as a display name. Your verified legal name comes from identity evidence. Admins cannot approve or override KYC.</p>
      <h3 style={{ marginTop: "1.5rem" }}>Your verification history</h3>
      {history.length === 0 ? <p>No verification attempts yet.</p> : <ol>
        {history.map(item => <li key={item.history_id} style={{ margin: "0.75rem 0" }}>
          {item.verification_environment === "SIMULATED" ? "Simulation: " : ""}{item.action_type.replaceAll("_", " ")} — {new Date(item.performed_at).toLocaleString("en-IN")}
          {item.reason_code && <span> ({item.reason_code.replaceAll("_", " ").toLowerCase()})</span>}
        </li>)}
      </ol>}
    </section>
  );
}
