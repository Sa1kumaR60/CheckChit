import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../languageContext';
const supportEmail=import.meta.env.VITE_SUPPORT_EMAIL || 'saikumarramavath60@gmail.com';
export default function SupportPage() {
  const { t }=useLanguage();
  const [subject,setSubject]=useState(''); const [reference,setReference]=useState(''); const [body,setBody]=useState(''); const [copied,setCopied]=useState(false);
  const href=`mailto:${supportEmail}?subject=${encodeURIComponent(subject || 'Smart Chit Fund support')}&body=${encodeURIComponent(`${body}\n\nReference: ${reference || 'Not provided'}`)}`;
  return <main className="glass-container comm-page"><h1>{t('Support')}</h1><section className="glass-card">
    <h2>{t('Email us')}</h2><p><a href={`mailto:${supportEmail}`}>{supportEmail}</a></p>
    <button className="btn btn-secondary" onClick={async()=>{await navigator.clipboard.writeText(supportEmail);setCopied(true);}}>{copied?'✓ ':''}{t('Copy email')}</button>
    <label className="form-label" htmlFor="support-subject">{t('Subject')}</label><input id="support-subject" className="form-input" value={subject} onChange={e=>setSubject(e.target.value)} maxLength={120}/>
    <label className="form-label" htmlFor="support-reference">{t('Transaction or group reference (optional)')}</label><input id="support-reference" className="form-input" value={reference} onChange={e=>setReference(e.target.value)} maxLength={100}/>
    <label className="form-label" htmlFor="support-body">{t('Describe your issue')}</label><textarea id="support-body" className="form-input" rows={5} value={body} onChange={e=>setBody(e.target.value)} maxLength={1500}/>
    <p>{t('Never include passwords, OTPs or full bank details.')}</p><a className="btn btn-primary" href={href}>{t('Open email app')}</a>
    <p>{t('Send the email from your email app to contact support.')}</p><Link to="/">{t('Dashboard')}</Link>
  </section></main>;
}
