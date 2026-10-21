import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { simulateKyc } from "../api/profileApi";

export default function KycSimulatorPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const state = params.get("state");
  const [identity, setIdentity] = useState("SELF");
  const [scenario, setScenario] = useState("SUCCESS");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async event => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await simulateKyc({ state, identity, scenario });
      navigate(`/kyc/callback?${new URLSearchParams({ state: result.state, code: result.code })}`, { replace: true });
    } catch (error) {
      setError(error.response?.data?.message || "Simulator unavailable. Start a new session from your KYC page.");
      setBusy(false);
    }
  };
  return <main className="glass-container" style={{ maxWidth: "650px", paddingTop: "2rem" }}>
    <section className="glass-card">
      <h1>Local KYC simulator</h1>
      <div className="alert alert-warning"><strong>This is our development simulator.</strong> It does not connect to DigiLocker or send SMS. Do not enter real identity details.</div>
      <p>Simulate sharing Aadhaar identity evidence and an issued PAN document. Both admins and members use this same test flow.</p>
      <form onSubmit={submit}>
        <div className="form-group mb-4">
          <label className="form-label" htmlFor="test-identity">Fictional identity</label>
          <select id="test-identity" className="form-input" value={identity} onChange={event => setIdentity(event.target.value)}>
            <option value="SELF">Unique identity for this account</option>
            <option value="SHARED_A">Shared identity A — use on two accounts to test duplicates</option>
            <option value="SHARED_B">Shared identity B</option>
          </select>
        </div>
        <div className="form-group mb-4">
          <label className="form-label" htmlFor="test-outcome">Test outcome</label>
          <select id="test-outcome" className="form-input" value={scenario} onChange={event => setScenario(event.target.value)}>
            <option value="SUCCESS">Both documents available and matching</option>
            <option value="MISSING_AADHAAR">Missing Aadhaar evidence</option>
            <option value="MISSING_PAN">Missing issued PAN document</option>
            <option value="DOCUMENT_MISMATCH">Aadhaar and PAN names differ</option>
            <option value="PROVIDER_UNAVAILABLE">Provider temporarily unavailable</option>
          </select>
        </div>
        <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} /> Simulate consent to share the fictional evidence.</label>
        {error && <div className="alert alert-danger" role="alert">{error}</div>}
        <div className="btn-group" style={{ marginTop: "1.5rem" }}>
          <button className="btn btn-primary" disabled={busy || !consent || !state}>{busy ? "Processing…" : "Share fictional evidence"}</button>
          <button type="button" className="btn btn-secondary" disabled={busy || !state} onClick={() => navigate(`/kyc/callback?${new URLSearchParams({ state, error: "access_denied" })}`, { replace: true })}>Cancel consent</button>
          <button type="button" className="btn btn-secondary" onClick={() => navigate("/profile?tab=kyc")}>Back to KYC</button>
        </div>
      </form>
    </section>
  </main>;
}
