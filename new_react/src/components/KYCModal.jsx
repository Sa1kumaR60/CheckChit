import { useNavigate } from "react-router-dom";

export default function KYCModal({ onClose }) {
  const navigate = useNavigate();
  return <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", display: "grid", placeItems: "center", zIndex: 1000 }}>
    <section className="glass-card" role="dialog" aria-modal="true" aria-labelledby="kyc-required-title" style={{ maxWidth: "450px", padding: "2rem" }}>
      <h2 id="kyc-required-title">Identity verification required</h2>
      <p>Complete Aadhaar identity and issued PAN verification from your profile before joining a group.</p>
      <div className="btn-group">
        <button className="btn btn-primary" onClick={() => navigate("/profile?tab=kyc")}>Go to my KYC page</button>
        <button className="btn btn-secondary" onClick={onClose}>Close</button>
      </div>
    </section>
  </div>;
}
