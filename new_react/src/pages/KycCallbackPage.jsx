import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { processKycCallback } from "../api/profileApi";
import { getToken } from '../utils/authStorage';

// Share the pending request across StrictMode mounts. Server-side consumption remains authoritative.
const callbacks = new Map();
let callbackAccountToken;
export default function KycCallbackPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const state = params.get("state");
  const code = params.get("code");
  const providerError = params.get("error");
  useEffect(() => {
    let active = true;
    const currentToken = getToken();
    if (currentToken !== callbackAccountToken) {
      callbacks.clear();
      callbackAccountToken = currentToken;
    }
    const key = `${state}:${code}:${providerError}`;
    if (!callbacks.has(key)) {
      // Bound memory and avoid persisting codes or tokens in browser storage.
      if (callbacks.size > 20) callbacks.clear();
      const request = state ? processKycCallback({ state, ...(code ? { code } : {}), ...(providerError ? { error: providerError } : {}) }) : Promise.reject(new Error("Missing verification session. Start again from your KYC page."));
      callbacks.set(key, request);
    }
    callbacks.get(key).then(value => { if (active) setResult(value); }).catch(error => {
      if (active) setError(error.response?.data?.message || error.message || "Unable to finish verification.");
    });
    return () => { active = false; };
  }, [state, code, providerError]);
  return <main className="glass-container" style={{ maxWidth: "650px", paddingTop: "2rem" }}>
    <section className="glass-card">
      <h1>{result?.mode === "SIMULATED" ? "KYC simulation result" : "DigiLocker identity verification"}</h1>
      <div role="status" aria-live="polite">
        {!result && !error && <p>Verifying your identity evidence…</p>}
        {result && <>
          <h2>{result.status === "VERIFIED" ? result.mode === "SIMULATED" ? "Simulation passed" : "Identity verified" : "Verification incomplete"}</h2>
          <p>{result.message}</p>
          {result.reasonCode === "DUPLICATE_IDENTITY" && <button className="btn btn-secondary" onClick={() => navigate("/forgot-password")}>Recover your account</button>}
        </>}
        {error && <p className="alert alert-danger">{error}</p>}
      </div>
      <button className="btn btn-primary" onClick={() => navigate("/profile?tab=kyc", { replace: true })}>Go to my KYC page</button>
    </section>
  </main>;
}
