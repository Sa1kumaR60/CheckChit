import {useEffect,useState} from 'react';
import api from '../api/client';
export default function TestCalendar(){
 const [state,setState]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{api.get('/testing/date').then(r=>setState(r.data)).catch(()=>{});},[]);
 if(!state?.enabled)return null;
 return <section className="glass-card"><h3>Testing calendar</h3><p>Test date: <strong>{state.date}</strong>. Applies to all your groups. Auction timers use actual elapsed minutes.</p><button className="btn btn-secondary" disabled={busy} onClick={async()=>{setBusy(true);try{setState((await api.post('/testing/next-day')).data);window.dispatchEvent(new Event('focus'));}catch(e){setError(e.response?.data?.message||e.message);}finally{setBusy(false);}}}>Advance one day</button>{error&&<p role="alert">{error}</p>}</section>;
}
