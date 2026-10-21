import { useState } from 'react';
import api from '../api/client';
import { useLanguage } from '../languageContext';
import { confirmSensitiveAction } from '../utils/actionConfirmation';
export default function WalletTransfer({ enabled,transfers=[],onChanged }) {
  const {t}=useLanguage();const [upi,setUpi]=useState('');const [amount,setAmount]=useState('');const [quote,setQuote]=useState(null);
  const [accepted,setAccepted]=useState(false);const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const review=async event=>{event.preventDefault();setBusy(true);setError('');try{const {data}=await api.post('/wallets/transfer-quote',{upi,amount});setQuote(data);setAccepted(false);}catch(e){setError(e.response?.data?.message||'Unable to prepare transfer.');}finally{setBusy(false);}};
  const confirm=async()=>{setBusy(true);setError('');try{const confirmation=await confirmSensitiveAction();await api.post('/wallets/transfers',{quoteId:quote.quoteId,acceptFee:accepted},{headers:{'X-Action-Confirmation':confirmation}});setQuote(null);setAmount('');await onChanged();}catch(e){setError(e.response?.data?.message||e.message);}finally{setBusy(false);}};
  return <section className="glass-card mt-8"><h2>{t('Transfer to UPI')}</h2>{!enabled&&<p>{t('Bank and UPI transfers are not available yet.')}</p>}
    {error&&<p role="alert">{error}</p>}
    <form onSubmit={review}><div className="wallet-transfer-grid"><label>{t('UPI ID')}<input className="form-input" value={upi} onChange={e=>{setUpi(e.target.value);setQuote(null);}} placeholder="name@bank" required disabled={!enabled||busy}/></label>
      <label>{t('Amount')} (₹)<input className="form-input" type="number" min="0.01" step="0.01" value={amount} onChange={e=>{setAmount(e.target.value);setQuote(null);}} required disabled={!enabled||busy}/></label></div>
      <button className="btn btn-primary mt-4" disabled={!enabled||busy}>{t('Review transfer')}</button></form>
    {quote&&<div className="comm-preview"><p>{t('Recipient')}: {quote.recipientName} · {quote.destination}</p><dl className="fee-summary">
      <dt>{t('Amount')}</dt><dd>₹{quote.amount}</dd><dt>{t('Fee')}</dt><dd>₹{quote.fee}</dd><dt>{t('Total wallet debit')}</dt><dd>₹{quote.totalDebit}</dd><dt>{t('Recipient receives')}</dt><dd>₹{quote.recipientReceives}</dd></dl>
      <label><input type="checkbox" checked={accepted} onChange={e=>setAccepted(e.target.checked)}/>{t('I accept the fee shown above.')}</label><div className="comm-actions"><button className="btn btn-primary" disabled={busy||!accepted} onClick={confirm}>{t('Confirm transfer')}</button></div></div>}
    {transfers.length>0&&<><h3 className="mt-4">{t('Transfer history')}</h3><div className="table-container"><table className="modern-table"><thead><tr><th>{t('Recipient')}</th><th>{t('Amount')}</th><th>{t('Fee')}</th><th>{t('Status')}</th></tr></thead><tbody>{transfers.map(tr=><tr key={tr.transfer_id}><td>{tr.recipient_name}<br/><small>{tr.destination}</small><br/><small>{tr.transfer_id}</small></td><td>₹{tr.amount}</td><td>₹{tr.fee}</td><td>{t(tr.status)}</td></tr>)}</tbody></table></div></>}
  </section>;
}
