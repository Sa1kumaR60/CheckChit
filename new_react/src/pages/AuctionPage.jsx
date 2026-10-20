import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/client';
import useLiveRefresh from '../hooks/useLiveRefresh';
export default function AuctionPage(){
 const navigate=useNavigate(), admin=sessionStorage.getItem('role')==='ADMIN';
 const [groups,setGroups]=useState([]),[selected,setSelected]=useState(''),[data,setData]=useState(null);
 const [month,setMonth]=useState(1),[increment,setIncrement]=useState(100),[bid,setBid]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const current=useRef('');
 const a=data?.auction, group=groups.find(g=>String(g.chit_id)===selected);
 const refresh=useCallback(async()=>{
  const list=(await api.get('/chits')).data;setGroups(list);
  if(!selected)return;
  const d=(await api.get(`/chits/${selected}`)).data;if(current.current!==selected)return;
  const latest=d.auctions?.find(x=>x.status==='RUNNING')||d.auctions?.[0];
  if(latest){const value=(await api.get(`/auctions/${latest.auction_id}`)).data;if(current.current===selected)setData(value);}
 },[selected]);
 useEffect(()=>{refresh().catch(e=>setMessage(e.response?.data?.message||e.message));},[refresh]);
 useLiveRefresh(refresh,{interval:2000,alwaysPoll:true});
 const auctionId=a?.auction_id, auctionStatus=a?.status;
 useEffect(()=>{
  if(!admin||!auctionId||auctionStatus!=='RUNNING')return;
  const beat=()=>api.post(`/auctions/${auctionId}/heartbeat`).catch(()=>{});beat();const timer=setInterval(beat,10000);return()=>clearInterval(timer);
 },[admin,auctionId,auctionStatus]);
 const act=async(path,body={})=>{setBusy(true);try{const r=await api.post(path,body);setMessage(r.data.message||'Updated successfully');await refresh();}catch(e){setMessage(e.response?.data?.message||e.message);}finally{setBusy(false);}};
 return <div className="glass-container"><button className="btn btn-secondary" onClick={()=>navigate(admin?'/admin':'/member')}>Dashboard</button>
 <h1>Monthly auctions and payouts</h1><p>Highest discount wins. Payments and payout release remain separate.</p>
 {message&&<p role="status" className="alert alert-info">{message}</p>}
 <label>Chit group<select className="form-select" value={selected} onChange={e=>{current.current=e.target.value;setSelected(e.target.value);setData(null);}}><option value="">Choose a group</option>{groups.filter(g=>admin||g.membership_status).map(g=><option key={g.chit_id} value={g.chit_id}>{g.group_name}</option>)}</select></label>
 {group&&<section className="glass-card"><p>Chit value: ₹{Number(group.chit_value).toLocaleString('en-IN')} · Opening minimum: ₹{(Number(group.chit_value)*Number(group.admin_commission_rate)).toFixed(2)}</p>
 {admin&&<div><label>Installment month<input className="form-input" type="number" min="1" max={group.duration_months} value={month} onChange={e=>setMonth(e.target.value)}/></label><label>Minimum increase (₹)<input className="form-input" type="number" min="0.01" step="0.01" value={increment} onChange={e=>setIncrement(e.target.value)}/></label><button className="btn btn-primary" disabled={busy||a?.status==='RUNNING'} onClick={()=>act('/auctions/start',{chit_id:group.chit_id,installment_number:Number(month),bid_increment:Number(increment)})}>{group.type==='FIXED'?'Prepare monthly allocation':'Start monthly auction'}</button></div>}
 {a&&<><h2>Month {a.installment_number} — {a.status}</h2><p>Control: {a.mode}{a.deadline_at?` · Deadline: ${new Date(a.deadline_at).toLocaleTimeString()}`:''}</p>
 <p>Leading bid: {data.leader?`₹${data.leader.discount_amount} — ${data.leader.name}`:'No bids yet'}</p>
 {a.status==='RUNNING'&&<><p>Minimum next bid: ₹{a.next_minimum}</p>{admin?<div><button className="btn btn-secondary" disabled={busy} onClick={()=>act(`/auctions/${a.auction_id}/resume`)}>Resume manual control</button><button className="btn btn-primary" disabled={busy} onClick={()=>{if(window.confirm('Close bidding and declare the highest bidder? Money will not be transferred.'))act(`/auctions/${a.auction_id}/calculate`);}}>Close and declare winner</button></div>:<div><label>Discount bid (₹)<input className="form-input" type="number" step="0.01" min={a.next_minimum} value={bid} onChange={e=>setBid(e.target.value)}/></label><button className="btn btn-primary" disabled={busy} onClick={()=>act(`/auctions/${a.auction_id}/bids`,{discount_amount:Number(bid)})}>Place bid</button><button className="btn btn-secondary" disabled={busy} onClick={()=>{if(window.confirm('Withdraw for this month? You cannot rejoin this auction.'))act(`/auctions/${a.auction_id}/withdraw`);}}>Withdraw from this auction</button></div>}</>}
 {a.status==='COMPLETED'&&<><p>Winner #{a.winning_member_id} · Prize before dues: ₹{a.winning_payout} · Commission: ₹{a.admin_commission_amount}</p>{a.released_at?<p>Payout released. Net payout: ₹{a.release_json?.netPayout}; dues settled: ₹{a.release_json?.deductions}; remaining debt: ₹{a.release_json?.remainingDebt}.</p>:<><p>Payout awaits organizer review and funding. Local releases are simulated wallet credits.</p>{data.payoutPreview&&<p>Dues and fines: ₹{data.payoutPreview.duesAndFines} · Deduction: ₹{data.payoutPreview.deductions} · Net payout: ₹{data.payoutPreview.netPayout} · Remaining debt: ₹{data.payoutPreview.remainingDebt}</p>}{admin&&<button className="btn btn-success" disabled={busy} onClick={()=>{if(window.confirm('Settle the winner’s dues, fund any shortfall from your wallet, and release this simulated payout?'))act(`/auctions/${a.auction_id}/release`);}}>Settle dues and release simulated payout</button>}</>}</>}
 <h3>Bid history</h3><table className="data-table"><thead><tr><th>Member</th><th>Discount</th><th>Status</th></tr></thead><tbody>{data.bids.map(b=><tr key={b.id}><td>{b.member_name}</td><td>₹{b.discount_amount}</td><td>{b.cancelled_reason||'Accepted'}{admin&&a.status==='RUNNING'&&!b.cancelled_reason&&<button className="btn btn-secondary" onClick={()=>{const reason=window.prompt('Reason for cancelling this bid');if(reason)act(`/auctions/${a.auction_id}/cancel`,{bid_id:b.id,reason});}}>Cancel bid</button>}</td></tr>)}</tbody></table></>}
 {!admin&&<button className="btn btn-secondary" onClick={()=>{const text=window.prompt('Describe the payout or auction issue');if(text)act('/testing/support',{chit_id:group.chit_id,message:text});}}>Raise support request</button>}
 </section>}</div>;
}
