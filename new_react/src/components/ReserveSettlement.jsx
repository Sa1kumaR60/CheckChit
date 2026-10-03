import { useState } from 'react';
import { reviewSettlement, confirmSettlement } from '../api/chitApi';
import { money } from '../utils/wizardFinance';

export default function ReserveSettlement({ chitId, closed, transferred, onClosed }) {
  const [review, setReview] = useState(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load() {
    setBusy(true); setError(''); setChecked(false); setReview(null);
    try { setReview(await reviewSettlement(chitId)); }
    catch (e) { setError(e.response?.data?.message || 'Unable to reconcile accounts.'); }
    finally { setBusy(false); }
  }
  async function close() {
    setBusy(true); setError('');
    try { await confirmSettlement(chitId, review.review_token); setReview(null); await onClosed(); }
    catch (e) { setError(e.response?.data?.message || 'Unable to close this group.'); setChecked(false); setReview(null); }
    finally { setBusy(false); }
  }
  return <section className="glass-card" aria-labelledby="reserve-settlement-heading">
    <h2 id="reserve-settlement-heading">CF2 Reserve &amp; Final Settlement</h2>
    <p>Members receive the full chit value. Only monthly commission leaves the reserve during the chit. All other funds stay available for member payouts.</p>
    {closed ? <p role="status">Group closed. Final closing balance transferred to the admin wallet: <strong>{money(transferred)}</strong>.</p> : <>
      <p>Month 1 commission is deferred. After the full duration, reconcile every payment, payout and commission, then review the transactions before closing.</p>
      <button className="btn btn-secondary" disabled={busy} onClick={load}>{busy ? 'Calculating…' : 'Calculate & Review Final Settlement'}</button>
      {error && <p className="alert alert-danger" role="alert">{error}</p>}
      {review && <>
        <dl className="fixed-payout-totals">
          <div><dt>Total Collected</dt><dd>{money(review.total_collected)}</dd></div>
          <div><dt>Member Payouts</dt><dd>{money(review.total_member_payouts)}</dd></div>
          <div><dt>Commission Already Paid</dt><dd>{money(review.commission_paid)}</dd></div>
          <div><dt>Remaining Reserve</dt><dd>{money(review.reserve_balance)}</dd></div>
          <div><dt>Commission to Settle</dt><dd>{money(review.pending_commission)}</dd></div>
          <div><dt>Final Closing Balance After Commission</dt><dd>{money(review.final_surplus)}</dd></div>
          <div><dt>Total Final Wallet Credit</dt><dd>{money(review.total_wallet_credit)}</dd></div>
        </dl>
        {review.errors.length > 0 && <ul className="alert alert-danger">{review.errors.map(e => <li key={e}>{e}</li>)}</ul>}
        <div className="table-container" style={{ maxHeight: '440px', overflow: 'auto' }}>
          <table className="modern-table"><thead><tr><th>ID / Date</th><th>Transaction</th><th>User</th><th>Amount</th></tr></thead>
            <tbody>{review.transactions.map(t => <tr key={t.transaction_id}>
              <td>{t.transaction_id}<br />{new Date(t.created_at).toLocaleDateString('en-IN')}</td>
              <td>{t.type.replaceAll('_', ' ')}<br />{t.description}</td><td>{t.user_id}</td><td>{money(t.amount)}</td>
            </tr>)}</tbody></table>
        </div>
        <label style={{ display: 'block', margin: '1rem 0' }}><input type="checkbox" checked={checked} disabled={!review.can_close || busy} onChange={e => setChecked(e.target.checked)} /> I reviewed all transactions, resolved all obligations, and confirm the group agreement authorizes this final balance transfer.</label>
        <button className="btn btn-primary" disabled={!review.can_close || !checked || busy} onClick={close}>Transfer {money(review.total_wallet_credit)} &amp; Close Group</button>
      </>}
    </>}
  </section>;
}
