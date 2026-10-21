import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getToken } from '../utils/authStorage';
import api from '../api/client';
import { useLanguage } from '../languageContext';
export default function CommunicationBar() {
  const { locale, changeLanguage,t } = useLanguage();
  const location = useLocation();
  const [counts,setCounts] = useState({ notifications:0,chats:0 });
  const [error,setError] = useState('');
  const authenticated = Boolean(getToken());
  useEffect(() => {
    if (!authenticated) return;
    let active=true;
    const refresh=async()=>{
      if (document.hidden) return;
      try { const [n,c]=await Promise.all([api.get('/notifications/summary'),api.get('/chats')]);
        if(active) setCounts({notifications:n.data.unread,chats:c.data.filter(r=>!r.muted).reduce((sum,r)=>sum+Number(r.unread),0)});
      } catch { /* Each destination displays its own fetch errors. */ }
    };
    refresh(); const timer=setInterval(refresh,10000); window.addEventListener('focus',refresh);
    return ()=>{active=false;clearInterval(timer);window.removeEventListener('focus',refresh);};
  },[authenticated,location.pathname]);
  return <aside className="communication-bar" aria-label="Account tools">
    {authenticated && <><Link to="/notifications">{t('Notifications')}{counts.notifications>0 && <span className="comm-count">{counts.notifications}</span>}</Link>
      <Link to="/chats">{t('Group chats')}{counts.chats>0 && <span className="comm-count">{counts.chats}</span>}</Link>
      <Link to="/security">{t('Account security')}</Link></>}
    <Link to="/support">{t('Support')}</Link>
    <label>{t('Change language')} <select aria-label={t('Change language')} value={locale} onChange={async e=>{try{await changeLanguage(e.target.value);setError('');}catch{setError('Unable to save language.');}}}>
      <option value="en">English</option><option value="te">తెలుగు</option><option value="hi">हिन्दी</option></select></label>
    {error && <span role="alert">{error}</span>}
  </aside>;
}
