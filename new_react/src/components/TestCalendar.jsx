import {useEffect,useState} from 'react';
import api from '../api/client';
export default function TestCalendar({onAdvance}){
 const [state,setState]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{api.get('/testing/date').then(r=>setState(r.data)).catch(()=>setError('Unable to load the testing calendar.'));},[]);
 if(!state?.enabled)return error?<p role="alert">{error}</p>:null;
 return <details className="glass-card test-calendar"><summary>Testing calendar · {state.date}</summary><p>{state.initialized?'Frozen test date':'Current date'}: <strong>{state.date}</strong>. Applies to all your groups. Security expiry and auction timers keep real time.</p><button className="btn btn-secondary" disabled={busy} onClick={async()=>{setBusy(true);setError('');try{setState((await api.post(state.initialized?'/testing/next-day':'/testing/start',{expected_date:state.date})).data);onAdvance?.();}catch(e){setError(e.response?.data?.message||e.message);api.get('/testing/date').then(r=>setState(r.data)).catch(()=>{});}finally{setBusy(false);}}}>{state.initialized?'Advance one day':'Start testing calendar'}</button>{error&&<p role="alert">{error}</p>}</details>;
}
