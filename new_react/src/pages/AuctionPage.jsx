import ResponsiveTable from "../components/ResponsiveTable";
import {useCallback,useEffect,useRef,useState} from 'react';
import {useNavigate} from 'react-router-dom';
import api from '../api/client';
import {confirmSensitiveAction} from '../utils/actionConfirmation';
import {getChits,getChitDetails} from '../api/chitApi';
import {getRole,getStoredUser} from '../utils/authStorage';
const money=n=>Number(n||0).toLocaleString('en-IN',{style:'currency',currency:'INR'});
export default function AuctionPage(){
 const navigate=useNavigate(),role=getRole(),user=getStoredUser();
 const userId=Number(user?.user_id||user?.id);
 const [groups,setGroups]=useState([]),[groupId,setGroupId]=useState(''),[details,setDetails]=useState(null);
 const [auctionId,setAuctionId]=useState(null),[data,setData]=useState(null),[month,setMonth]=useState(1),[increment,setIncrement]=useState(100),[bid,setBid]=useState('');
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[now,setNow]=useState(Date.now()),[offset,setOffset]=useState(0);
 const [payout,setPayout]=useState(null);
 const selection=useRef(0);
 const refresh=useCallback(async(id)=>{const {data:result}=await api.get(`/auctions/${id}`);return result;},[]);
 useEffect(()=>{let active=true;getChits().then(rows=>{if(active)setGroups(rows.filter(g=>g.type==='AUCTION'));}).catch(e=>{if(active)setError(e.response?.data?.message||e.message);});return()=>{active=false;};},[]);
 useEffect(()=>{
   if(!auctionId)return;
   let active=true,inFlight=false;
   const poll=async()=>{if(inFlight)return;inFlight=true;try{const result=await refresh(auctionId);if(active){setData(result);if(result.auction.server_time)setOffset(Date.parse(result.auction.server_time)-Date.now());}}catch(e){if(active)setError(e.response?.data?.message||e.message);}finally{inFlight=false;}};
   poll();const timer=setInterval(poll,2000);return()=>{active=false;clearInterval(timer);};
 },[auctionId,refresh]);
 const running=data?.auction?.status==='RUNNING',modern=data?.auction?.flow_version===2;
 useEffect(()=>{
   if(role!=='ADMIN'||!auctionId||!running||!modern)return;
   const beat=()=>api.post(`/auctions/${auctionId}/heartbeat`).catch(()=>{});
   beat();const timer=setInterval(beat,10000);return()=>clearInterval(timer);
 },[role,auctionId,running,modern]);
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
 const select=async id=>{
   const request=++selection.current;setGroupId(id);setPayout(null);setData(null);setAuctionId(null);setDetails(null);setError('');setBid('');
   if(!id)return;
   try{const result=await getChitDetails(id);if(request!==selection.current)return;setDetails(result);const list=[...(result.auctions||[])].sort((a,b)=>Number(b.installment_number)-Number(a.installment_number));setMonth(list.length?Number(list[0].installment_number)+1:1);setAuctionId(list[0]?.auction_id||null);}catch(e){setError(e.response?.data?.message||e.message);}
 };
 const action=async(kind,body={})=>{setBusy(true);setError('');try{await api.post(`/auctions/${auctionId}/${kind}`,body);setData(await refresh(auctionId));if(kind==='bids')setBid('');}catch(e){if(e.response?.status===410||e.response?.data?.code==='LEGACY_FINANCIAL_WORKFLOW_RETIRED'){setError(e.response?.data?.message||'This legacy auction workflow is retired and read-only.');}else{setError(e.response?.data?.message||e.message);}}finally{setBusy(false);}};
 const start=async()=>{setBusy(true);setError('');try{const result=await api.post('/auctions/start',{chit_id:Number(groupId),installment_number:Number(month),bid_increment:Number(increment)});setAuctionId(result.data.auction.auction_id);setDetails(await getChitDetails(groupId));}catch(e){setError(e.response?.data?.message||e.message);}finally{setBusy(false);}};
 const previewPayout=async()=>{setBusy(true);setError('');try{const {data:p}=await api.get(`/auctions/${auctionId}/payout-preview`);setPayout(p);}catch(e){setError(e.response?.data?.message||e.message);}finally{setBusy(false);}};
 const releasePayout=async()=>{setBusy(true);setError('');try{const confirmation=await confirmSensitiveAction();await api.post(`/auctions/${auctionId}/release`,{preview_token:payout.preview_token},{headers:{'X-Action-Confirmation':confirmation}});setPayout(null);setData(await refresh(auctionId));}catch(e){setPayout(null);setError(e.response?.data?.message||e.message);}finally{setBusy(false);}};
 const a=data?.auction,leader=data?.leader;
 const receipt=a?.release_json?(typeof a.release_json==='string'?JSON.parse(a.release_json):a.release_json):null;
 const withdrawn=data?.withdrawals?.some(w=>Number(w.member_id)===userId);
 const leading=Number(leader?.member_id)===userId;
 const remaining=a?.deadline_at?Math.max(0,Math.ceil((Date.parse(a.deadline_at)-(now+offset))/1000)):null;
 return <div><nav className="navbar"><div className="nav-brand">Checkchit</div><button className="btn btn-secondary" onClick={()=>navigate(role==='ADMIN'?'/admin':'/member')}>Dashboard</button></nav>
 <main className="glass-container"><h1>Monthly Auctions</h1><p>Highest discount wins. Enter bids in whole rupees. Winning and receiving the payout are separate steps.</p>
 {error&&<div role="alert" className="alert alert-danger">{error}</div>}
 <section className="glass-card"><label>Chit group<select className="form-select" value={groupId} disabled={busy} onChange={e=>select(e.target.value)}><option value="">Choose an auction group</option>{groups.map(g=><option key={g.chit_id} value={g.chit_id}>{g.group_name} — {money(g.chit_value)}</option>)}</select></label>
 {details&&<><p>Opening minimum: {money(Number(details.chit.chit_value)*Number(details.chit.admin_commission_rate))}. All members pay the group's fixed installment.</p>
 <label>Auction history<select className="form-select" value={auctionId||''} disabled={busy} onChange={e=>{setPayout(null);setData(null);setAuctionId(Number(e.target.value)||null);}}><option value="">Choose a month</option>{details.auctions?.map(x=><option key={x.auction_id} value={x.auction_id}>Month {x.installment_number} — {Number(x.auction_id)===Number(a?.auction_id)?a.status:x.status}</option>)}</select></label>
 {role==='ADMIN'&&!running&&<div className="grid-2"><label>Installment month<input className="form-input" type="number" min="1" max={details.chit.duration_months} value={month} onChange={e=>setMonth(e.target.value)}/></label><label>Minimum bid increase (INR)<input className="form-input" type="number" min="1" step="1" value={increment} onChange={e=>setIncrement(e.target.value)}/></label><button className="btn btn-primary" disabled={busy} onClick={start}>Start auction</button></div>}</>}
 </section>
 {a&&<section className="glass-card"><h2>Month {a.installment_number} — {a.status}</h2>
 {!modern?<p>This legacy auction workflow is retired and read-only. Historical records are preserved.</p>:<>
 <p>Control: <strong>{a.mode}</strong>. Minimum increase: {money(a.increment_amount)}.</p>
 <p>Disconnect wait: {a.rules.reconnect_minutes} min; stable bid: {a.rules.stable_minutes} min; final window: {a.rules.final_minutes} min.</p>
 {remaining!==null&&<p role="status">{a.mode==='FINAL'?'Final bidding window':'Stable bid window'}: {Math.floor(remaining/60)}m {remaining%60}s remaining</p>}
 {a.mode==='NO_BIDS'&&<p>No bids were received. The auction is waiting for the admin to resume or for an eligible member to bid. No winner has been invented.</p>}
 {leader&&<p>Highest bid: <strong>{money(leader.discount_amount)}</strong> by {leader.name}</p>}
 {running&&<p>Next minimum bid: <strong>{money(a.next_minimum)}</strong>. Any whole-rupee amount at or above this minimum is allowed.</p>}
 {running&&role==='ADMIN'&&<div className="btn-group"><button className="btn btn-primary" disabled={busy||!leader} onClick={()=>action('close')}>Close auction and declare winner</button>{a.mode!=='MANUAL'&&<button className="btn btn-secondary" disabled={busy} onClick={()=>action('resume')}>Resume manual control</button>}</div>}
 {running&&role==='MEMBER'&&(withdrawn?<p>You exited bidding for this month. Your chit membership remains active.</p>:leading?<p>You are the highest bidder. Wait for another member to outbid you.</p>:<div><label>Your discount (INR)<input className="form-input" type="number" min={a.next_minimum} step="1" value={bid} onChange={e=>setBid(e.target.value)}/></label><div className="btn-group"><button className="btn btn-primary" disabled={busy||bid===''} onClick={()=>action('bids',{discount_amount:Number(bid)})}>Place bid</button><button className="btn btn-secondary" disabled={busy} onClick={()=>{if(window.confirm('Exit bidding for this month? You cannot rejoin this month, and your installments remain due.'))action('withdraw');}}>Exit this month's bidding</button></div></div>)}
 </>}
 {a.status==='COMPLETED'&&<div className="alert alert-info">Winner: member #{a.winning_member_id}. Discount: {money(a.winning_discount_amount)}. Prize before dues and fines: {money(a.winning_payout)}.{modern&&!a.released_at&&' Payout is pending; declaring the winner has not transferred money.'}</div>}
 {modern&&a.status==='COMPLETED'&&role==='ADMIN'&&!a.released_at&&<div>
 <button className="btn btn-primary" disabled={busy} onClick={previewPayout}>Review payout</button>
 {payout&&Number(payout.auction_id)===Number(auctionId)&&<section><h3>Payout review</h3><p>Direct Payout Obligation: creates an explicit member prize &amp; organizer commission obligation directly via Cash, UPI, or Bank Transfer.</p>
 <p>Prize: {money(payout.gross_prize)}. Dues and fines deducted: {money(payout.withheld)}. Winner receives: <strong>{money(payout.net_payout)}</strong>. Dues remaining: {money(payout.remaining_dues)}.</p>
 <p>Commission from discount: {money(payout.commission)}. Unencumbered custody available: {money(payout.available_collections)}. Shortfall: <strong>{money(payout.admin_funding)}</strong>.</p>
 <ResponsiveTable className="data-table"><thead><tr><th>Installment</th><th>Principal deducted</th><th>Fine deducted</th><th>Result</th></tr></thead><tbody>{payout.deductions.map(d=><tr key={d.installment_number}><td>{d.installment_number}</td><td>{money(d.principal)}</td><td>{money(d.fine)}</td><td>{d.cleared?'Cleared':'Partly paid'}</td></tr>)}</tbody></ResponsiveTable>
 <p>Dividend credits: {payout.distributions.map(d=>`Member #${d.member_id}: ${money(d.amount)}`).join('; ')||'None'}.</p>
 {payout.shortfall_detected&&<p role="status">Collection shortfall detected ({money(payout.admin_funding)}). Disbursements will be capped to available custody or verified organizer advances.</p>}
 <button className="btn btn-primary" disabled={busy||!payout.can_release} onClick={releasePayout}>Record direct payout obligation</button></section>}
 </div>}
 {modern&&a.released_at&&<p role="status">Direct payout obligation recorded ({a.payout_status || 'PENDING'}). {receipt&&`Net prize: ${money(receipt.net_payout)} after ${money(receipt.withheld)} in dues and fines.`}</p>}
 <h3>Bid history</h3><ResponsiveTable className="data-table"><thead><tr><th>Member</th><th>Discount</th><th>Status</th></tr></thead><tbody>{data.bids?.map((b,i)=><tr key={b.id||b.bid_id||i}><td>{b.member_name||b.name||b.member_id}</td><td>{money(b.discount_amount)}</td><td>{b.cancelled_reason||'Accepted'}{modern&&role==='ADMIN'&&running&&!b.cancelled_reason&&<button className="btn btn-secondary" disabled={busy} onClick={()=>{const reason=window.prompt('Reason for cancelling this bid:');if(reason)action('cancel',{bid_id:b.id,reason});}}>Cancel bid</button>}</td></tr>)}</tbody></ResponsiveTable>
 </section>}
 </main></div>;
}
