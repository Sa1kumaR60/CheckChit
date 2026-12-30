import { useEffect, useRef, useState } from 'react';
import api from '../api/client';
import { useLanguage } from '../languageContext';

export default function ActionConfirmation() {
  const { t } = useLanguage();
  const [request,setRequest] = useState(null);
  const [password,setPassword] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const dialog=useRef(null),previousFocus=useRef(null);
  useEffect(() => {
    const listener = event => { previousFocus.current=document.activeElement;setRequest(event.detail); setPassword(''); setError(''); };
    window.addEventListener('confirm-sensitive-action',listener);
    return () => window.removeEventListener('confirm-sensitive-action',listener);
  }, []);
  useEffect(()=>{
    if(!request){previousFocus.current?.focus();return;}
    const keys=event=>{
      if(event.key==='Escape'&&!busy){event.preventDefault();request.reject(new Error('Action cancelled.'));setRequest(null);setPassword('');}
      if(event.key==='Tab'){
        const targets=[...dialog.current.querySelectorAll('input,button')].filter(el=>!el.disabled);
        const first=targets[0],last=targets.at(-1);
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
      }
    };
    document.addEventListener('keydown',keys);return()=>document.removeEventListener('keydown',keys);
  },[request,busy]);
  if (!request) return null;
  const submit = async event => {
    event.preventDefault(); setBusy(true);
    try {
      const { data } = await api.post('/auth/confirm-action', {
        password,
        ...(request.actionScope ? { action_scope: request.actionScope } : {}),
      });
      request.resolve(data.confirmation);
      setRequest(null);
      setPassword('');
    }
    catch (e) { setError(e.response?.data?.message || 'Unable to confirm.'); }
    finally { setBusy(false); }
  };
  return <div className="comm-modal-backdrop"><section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="confirmation-title" className="glass-card comm-modal">
    <h2 id="confirmation-title">{t('Confirm your password')}</h2>
    <form onSubmit={submit}><label className="form-label" htmlFor="action-password">{t('Password')}</label>
      <input id="action-password" className="form-input" type="password" autoComplete="current-password" autoFocus required value={password} onChange={e=>setPassword(e.target.value)} />
      {error && <p role="alert">{error}</p>}<div className="comm-actions"><button className="btn btn-primary" disabled={busy}>{t('Confirm')}</button>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>{request.reject(new Error('Action cancelled.'));setRequest(null);setPassword('');}}>{t('Cancel')}</button></div>
    </form></section></div>;
}
