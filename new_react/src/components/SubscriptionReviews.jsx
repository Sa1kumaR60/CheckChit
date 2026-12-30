import {useEffect,useState} from 'react';
import api from '../api/client';
export default function SubscriptionReviews(){
 const [rows,setRows]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{api.get('/subscriptions/review').then(r=>setRows(r.data.requests)).catch(e=>{if(e.response?.status!==403)setError('Subscription reviews are unavailable.');});},[]);
 async function review(r,action){setBusy(true);try{await api.post(`/subscriptions/${r.chit_id}/review/${r.id}`,{action});setRows(rows.filter(x=>x.id!==r.id));setError('');}catch(e){setError(e.response?.data?.message||'Review failed.');}finally{setBusy(false);}}
 if(!rows&&!error)return null;
 return <section className="card" style={{padding:20,marginBottom:20}}><h2>Platform owner · Subscription requests</h2>{error&&<p role="alert">{error}</p>}{rows?.length===0&&<p>No requests awaiting review.</p>}{rows?.map(r=><div key={r.id}><h3>{r.group_name}</h3><p>{r.old_months} → {r.months} months / members · ₹{r.old_value} → ₹{r.chit_value}</p><p>Additional fee: ₹{r.amount}. Approval does not mark this fee as paid.</p><button disabled={busy} onClick={()=>review(r,'approve')}>Approve</button> <button disabled={busy} onClick={()=>review(r,'reject')}>Reject</button></div>)}</section>;
}
