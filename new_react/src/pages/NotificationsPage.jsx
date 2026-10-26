import { useCallback,useEffect,useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/client';
import { getRole } from '../utils/authStorage';
import { useLanguage } from '../languageContext';
const smsLabels={QUEUED:'Queued',PROCESSING:'Processing',ACCEPTED:'Accepted by SMS provider',DELIVERED:'Delivered',FAILED:'Delivery failed',UNAVAILABLE:'Service not connected',SKIPPED:'Not sent'};
const failureLabels={PHONE_NOT_VERIFIED:'Phone not verified',CONTACT_NOT_VERIFIED:'Phone not verified',PREFERENCE:'SMS preference disabled',DELIVERY_UNKNOWN:'Delivery outcome unknown',PROVIDER_REJECTED:'Provider rejected delivery',INSTALLMENT_PAID:'Installment already paid',INVITATION_RESOLVED:'Invitation resolved'};
const typeLabels={SECURITY_ALERT:'Security alert',GROUP_UPDATE:'Group update',INVITATION:'Invitation',PAYMENT:'Payment',PAYOUT:'Payout',REMINDER:'Payment reminder',KYC_STATUS:'Identity verification',FUNDING:'Wallet funding',TRANSFER:'Transfer',ANNOUNCEMENT:'Announcement'};
export default function NotificationsPage(){
  const {t,locale}=useLanguage(); const [rows,setRows]=useState([]);const [sent,setSent]=useState([]);const [tab,setTab]=useState('inbox');const [unread,setUnread]=useState(false);const [preferences,setPreferences]=useState(null);const [error,setError]=useState('');const [more,setMore]=useState(false);
  const load=useCallback(async()=>{const [n,p]=await Promise.all([api.get('/notifications'),api.get('/notifications/preferences')]);setRows(n.data);setMore(n.data.length===50);setPreferences(p.data);},[]);
  useEffect(()=>{const timer=setTimeout(()=>load().catch(e=>setError(e.response?.data?.message||'Unable to load notifications.')),0);return()=>clearTimeout(timer);},[load,locale]);
  const act=async fn=>{try{await fn();setError('');}catch(e){setError(e.response?.data?.message||'Unable to update.');}};
  return <main className="glass-container comm-page"><h1>{t('Notifications')}</h1>{error&&<p role="alert">{error}</p>}
    <div className="comm-actions"><button className={`btn ${tab==='inbox'?'btn-primary':'btn-secondary'}`} onClick={()=>setTab('inbox')}>{t('Inbox')}</button>
      {getRole()==='ADMIN'&&<button className="btn btn-secondary" onClick={()=>act(async()=>{setSent((await api.get('/notifications/sent')).data);setTab('sent');})}>{t('Sent history')}</button>}</div>
    {preferences&&<details className="glass-card"><summary>{t('Routine SMS reminders')}</summary><label><input type="checkbox" checked={Boolean(preferences.routineSms)} onChange={e=>act(async()=>{const {data}=await api.put('/notifications/preferences',{language:locale,routineSms:e.target.checked});setPreferences(data);})}/>{t('Routine SMS reminders')}</label><p>{t('Security and transaction notices remain enabled.')}</p>
      {!preferences.smsAvailable&&<p>{t('SMS delivery is not connected yet.')}</p>}{!preferences.phoneVerified&&<p>{t('Your phone must be verified before SMS can be delivered.')}</p>}</details>}
    {tab==='inbox'&&<label><input type="checkbox" checked={unread} onChange={e=>setUnread(e.target.checked)}/>{t('Unread')}</label>}
    {(tab==='inbox'?rows.filter(n=>!unread||!n.is_read):sent).map(n=><article key={n.notification_id} className={`glass-card notification-card ${n.is_read?'':'notification-unread'}`}>
      <div className="comm-section-heading"><strong>{t(typeLabels[n.type] || n.type.replaceAll('_',' '))}</strong><time>{new Date(n.created_at).toLocaleString(`${locale}-IN`,{timeZone:'Asia/Kolkata'})}</time></div>
      {n.recipient&&<p>{t('Recipient')}: {n.recipient} · {n.group_name}</p>}<p>{n.message}</p>{n.sms_status&&<small>{t('SMS status')}: {t(smsLabels[n.sms_status] || n.sms_status)} {failureLabels[n.sms_failure]&&`(${t(failureLabels[n.sms_failure])})`}</small>}
      {tab==='inbox'&&<div className="comm-actions">{n.action_url?.startsWith('/')&&!n.action_url.startsWith('//')&&<Link className="btn btn-secondary" to={n.action_url}>{t('Open')}</Link>}
        {!n.is_read&&<button className="btn btn-secondary" onClick={()=>act(async()=>{await api.put(`/notifications/${n.notification_id}/read`);setRows(old=>old.map(r=>r.notification_id===n.notification_id?{...r,is_read:1}:r));})}>{t('Mark as read')}</button>}
        {n.type==='SECURITY_ALERT'&&<Link to="/security">{t('This wasn’t me')}</Link>}</div>}</article>)}
    {tab==='inbox'&&!rows.length&&<p>{t('No notifications.')}</p>}
    {tab==='inbox'&&more&&<button className="btn btn-secondary" onClick={()=>act(async()=>{const {data}=await api.get('/notifications',{params:{before:rows.at(-1)?.notification_id}});setRows(old=>[...old,...data]);setMore(data.length===50);})}>{t('Load more')}</button>}
  </main>;
}
