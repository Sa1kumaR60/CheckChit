import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../api/client';
import { clearAuthSession } from '../utils/authStorage';
import { confirmSensitiveAction } from '../utils/actionConfirmation';
import { useLanguage } from '../languageContext';
import NativeBiometricSettings from '../components/NativeBiometricSettings';
import NativePushSettings from '../components/NativePushSettings';
export default function SecurityPage() {
  const { t }=useLanguage(); const navigate=useNavigate(); const [error,setError]=useState('');
  const [prefs,setPrefs]=useState(null),[code,setCode]=useState(''),[sent,setSent]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  useEffect(()=>{api.get('/notifications/preferences').then(r=>setPrefs(r.data)).catch(()=>setError('Unable to load phone verification.'));},[]);
  const requestCode=async()=>{setBusy(true);setError('');try{
    const confirmation=await confirmSensitiveAction();await api.post('/profile/phone-verification',{},{headers:{'X-Action-Confirmation':confirmation}});setSent(true);setNotice(t('Code requested. Check your phone.'));
  }catch(e){setError(e.response?.data?.message || e.message);}finally{setBusy(false);}};
  const verify=async e=>{e.preventDefault();setBusy(true);setError('');try{await api.post('/profile/phone-verification/confirm',{code});setPrefs({...prefs,phoneVerified:true});setSent(false);setCode('');setNotice(t('Phone verified.'));}catch(e){setError(e.response?.data?.message || e.message);}finally{setBusy(false);}};
  const revoke=async()=>{try{const confirmation=await confirmSensitiveAction();await api.post('/auth/revoke-sessions',{}, {headers:{'X-Action-Confirmation':confirmation}});clearAuthSession();navigate('/');}catch(e){setError(e.response?.data?.message || e.message);}};
  return <main className="glass-container comm-page"><h1>{t('Account security')}</h1><section className="glass-card"><h2>{t('This wasn’t me')}</h2>
    <p>{t('Review unexpected activity, sign out other devices and reset your password. If you cannot access your account, contact support.')}</p>
    {error && <p role="alert">{error}</p>}<div className="comm-actions"><button className="btn btn-primary" onClick={revoke}>{t('Sign out all sessions')}</button>
    <Link className="btn btn-secondary" to="/forgot-password">{t('Reset password')}</Link><Link className="btn btn-secondary" to="/support">{t('Support')}</Link></div></section>
    <section className="glass-card"><h2>{t('Phone verification')}</h2>{notice && <p role="status">{notice}</p>}
      {prefs?.phoneVerified?<p>{t('Phone verified.')}</p>:<><p>{t('Your phone must be verified before SMS can be delivered.')}</p>
        {!prefs?.smsAvailable && <p>{t('SMS delivery is not connected yet.')}</p>}
        <button className="btn btn-primary" disabled={!prefs?.smsAvailable||busy} onClick={requestCode}>{t('Request verification code')}</button>
        {sent && <form onSubmit={verify}><label>{t('Verification code')}<input className="form-input" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={e=>setCode(e.target.value)}/></label><button className="btn btn-primary" disabled={busy}>{t('Verify')}</button></form>}</>}
    </section><NativeBiometricSettings /><NativePushSettings /></main>;
}
