import { useState } from "react";
import { getMemberVerification } from "../api/profileApi";

export default function MemberVerificationLookup({ phone, onResult }) {
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(null);
  const check = async () => {
    const checkedPhone = phone.trim();
    setBusy(true);
    try {
      const { member } = await getMemberVerification(checkedPhone);
      setChecked({ phone: checkedPhone, member });
      onResult?.({ phone: checkedPhone, ...member });
    } catch (error) {
      setChecked({ phone: checkedPhone, error: error.response?.data?.message || "Unable to check status." });
      onResult?.({ phone: checkedPhone, verified: false });
    } finally { setBusy(false); }
  };
  return <div style={{ marginTop: "0.5rem" }}>
    <button type="button" className="btn btn-secondary" disabled={busy || !phone.trim()} onClick={check}>{busy ? "Checking…" : "Check verification"}</button>
    {checked?.phone === phone.trim() && <p role="status" style={{ marginTop: "0.5rem" }}>
      {checked.error || `${checked.member.name}: ${checked.member.verified ? checked.member.simulated ? "Simulation passed" : "Verified" : "Not verified"}`}
    </p>}
  </div>;
}
