import { useCallback, useEffect, useState } from 'react';
import api from '../api/client';
import { useLanguage } from '../languageContext';

export default function InvitationHistory({ chitId, onChange }) {
  const {t}=useLanguage();
  const [items,setItems]=useState([]), [error,setError]=useState(''), [busy,setBusy]=useState(null);
  const load=useCallback(async()=>setItems((await api.get(`/chits/${chitId}/invitations`)).data),[chitId]);
  useEffect(()=>{load().catch(e=>setError(e.response?.data?.message || t('Unable to load invitations.')));},[load,t]);
  const change=async(item,action)=>{
    setBusy(item.invitation_id);setError('');
    try {
      if(action==='cancel') await api.post(`/chits/invitations/${item.invitation_id}/respond`,{action});
      else await api.post(`/chits/${chitId}/invite`,{phone:item.invitee_phone});
      await load();await onChange();
    }catch(e){setError(e.response?.data?.message || t('Unable to update invitation.'));}
    finally{setBusy(null);}
  };
  return <section className="glass-card"><h2>{t('Invitation history')}</h2>
    <p>{t('Invitations expire after seven days. Resending creates a new invitation and checks member eligibility again.')}</p>
    {error && <p className="error-message" role="alert">{error}</p>}
    {!items.length?<p>{t('No invitations yet.')}</p>:<div className="table-container"><table className="modern-table"><thead><tr>
      <th>{t('Member')}</th><th>{t('Status')}</th><th>{t('Expires')}</th><th>{t('Action')}</th></tr></thead><tbody>
      {items.map((item,index)=><tr key={item.invitation_id}><td>{item.name}</td><td>{t(item.status)}</td><td>{new Date(item.expires_at).toLocaleString()}</td><td>
        {item.status==='PENDING'?<button className="btn btn-secondary" disabled={busy!==null} onClick={()=>change(item,'cancel')}>{t('Cancel invitation')}</button>:
          ['CANCELLED','EXPIRED','REJECTED'].includes(item.status) && !items.slice(0,index).some(i=>i.user_id===item.user_id) && <button className="btn btn-primary" disabled={busy!==null} onClick={()=>change(item,'resend')}>{t('Resend invitation')}</button>}
      </td></tr>)}
    </tbody></table></div>}
  </section>;
}
