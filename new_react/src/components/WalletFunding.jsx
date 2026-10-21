import {useRef,useState} from 'react';
import api from '../api/client';
import {useLanguage} from '../languageContext';
export default function WalletFunding({enabled,orders}) {
  const {t}=useLanguage();
  const [amount,setAmount]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const request=useRef(null);
  const submit=async e=>{
    e.preventDefault();setBusy(true);setError('');
    if(request.current?.amount!==amount)request.current={amount,clientKey:crypto.randomUUID()};
    try {
      const {data}=await api.post('/wallets/funding-orders',request.current);
      if(data.status==='PENDING' && data.checkout_url) window.location.assign(data.checkout_url);
      else setError(t('Check your wallet history for the payment status.'));
    }catch(e){setError(e.response?.data?.message || t('Unable to start payment.'));}
    finally{setBusy(false);}
  };
  return <section className="glass-card"><h2>{t('Add money')}</h2>{!enabled?<p>{t('Online wallet funding is not available yet.')}</p>:<form onSubmit={submit}>
    <label>{t('Amount')} (₹)<input className="form-input" inputMode="decimal" required value={amount} onChange={e=>setAmount(e.target.value)}/></label>
    <button className="btn btn-primary" disabled={busy}>{t('Continue to payment')}</button></form>}
    {error && <p role="alert">{error}</p>}
    {orders.length>0 && <><h3>{t('Funding history')}</h3>{orders.map(o=><p key={o.order_id}>₹{o.amount} · {t(o.status)} · <code>{o.order_id}</code></p>)}</>}
  </section>;
}
