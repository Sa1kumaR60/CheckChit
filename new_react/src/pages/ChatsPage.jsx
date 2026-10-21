import { useEffect,useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/client';
import { useLanguage } from '../languageContext';
export default function ChatsPage(){
  const {t}=useLanguage();const [rooms,setRooms]=useState([]);const [error,setError]=useState('');
  useEffect(()=>{api.get('/chats').then(r=>setRooms(r.data)).catch(e=>setError(e.response?.data?.message||'Unable to load chats.'));},[]);
  return <main className="glass-container comm-page"><h1>{t('Group chats')}</h1>{error&&<p role="alert">{error}</p>}
    {rooms.map(r=><Link key={r.chit_id} to={`/chits/${r.chit_id}?tab=chat`} className="glass-card comm-room"><strong>{r.name}</strong><span>{r.status} · {r.unread} {t('Unread')}</span></Link>)}
    {!rooms.length&&!error&&<p>Join a chit group to access its conversation.</p>}</main>;
}
