import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/client';
import { useLanguage } from '../languageContext';

export default function GroupChat({ chitId }) {
  const { t,locale }=useLanguage();
  const [data,setData]=useState(null); const [messages,setMessages]=useState([]); const [error,setError]=useState('');
  const [body,setBody]=useState(''); const [reply,setReply]=useState(null); const [editing,setEditing]=useState(null);
  const [announcement,setAnnouncement]=useState(false); const [ack,setAck]=useState(false); const [sms,setSms]=useState(false);
  const [preview,setPreview]=useState(null); const [busy,setBusy]=useState(false); const [hasMore,setHasMore]=useState(false);
  const [moderation,setModeration]=useState(null); const [reason,setReason]=useState(''); const [until,setUntil]=useState('');
  const [acknowledgements,setAcknowledgements]=useState(null); const pending=useRef(null); const scroll=useRef(null);
  const initialized=useRef(false),follow=useRef(true),lastMarked=useRef(0);
  const base=`/chats/${chitId}`;
  const load=useCallback(async()=>{
    const response=await api.get(base);
    setData(response.data);
    if(!initialized.current){setHasMore(response.data.hasMore);initialized.current=true;}
    setMessages(old=>{const map=new Map(old.map(m=>[m.message_id,m]));for(const m of response.data.messages)map.set(m.message_id,m);return [...map.values()].sort((a,b)=>a.message_id-b.message_id);});
  },[base]);
  const markVisible=useCallback(()=>{
    if(!scroll.current || document.hidden || !document.hasFocus())return;
    const bottom=scroll.current.getBoundingClientRect().bottom;
    let latest=0;
    for(const message of scroll.current.querySelectorAll('.chat-message'))if(message.getBoundingClientRect().bottom<=bottom+2) latest=Math.max(latest,Number(message.id.replace('message-','')));
    if(latest>lastMarked.current){lastMarked.current=latest;api.put(`${base}/state`,{lastReadId:latest}).catch(()=>{lastMarked.current=0;});}
  },[base]);
  useEffect(()=>{
    if(follow.current && scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;
    const frame=requestAnimationFrame(markVisible);return()=>cancelAnimationFrame(frame);
  },[messages,markVisible]);
  useEffect(()=>{
    let active=true;
    const refresh=()=>{if(!document.hidden)load().catch(e=>{if(active)setError(e.response?.data?.message || 'Unable to load conversation.');});};
    refresh();const timer=setInterval(refresh,4000);window.addEventListener('focus',refresh);
    return()=>{active=false;clearInterval(timer);window.removeEventListener('focus',refresh);};
  },[load]);
  const act=async action=>{setError('');setBusy(true);try{await action();await load();}catch(e){setError(e.response?.data?.message || e.message || 'Unable to complete request.');}finally{setBusy(false);}};
  const send=async confirmation=>act(async()=>{
    if(editing){await api.patch(`${base}/messages/${editing}`,{body});setEditing(null);}
    else{
      const signature=JSON.stringify([body,reply?.message_id,announcement,ack,sms]);
      if(pending.current?.signature!==signature)pending.current={signature,key:crypto.randomUUID()};
      await api.post(`${base}/messages`,{body,replyTo:reply?.message_id,clientKey:pending.current.key,announcement,requiresAck:ack,sms,confirmation});
      pending.current=null;
    }
    setBody('');setReply(null);setPreview(null);setSms(false);setAck(false);setAnnouncement(false);
  });
  const submit=event=>{event.preventDefault();if(sms&&!editing)act(async()=>setPreview((await api.post(`${base}/preview`,{body})).data));else send();};
  const older=()=>act(async()=>{follow.current=false;const {data:page}=await api.get(base,{params:{before:messages[0]?.message_id}});setMessages(old=>[...page.messages,...old.filter(m=>!page.messages.some(p=>p.message_id===m.message_id))]);setHasMore(page.hasMore);});
  if(!data)return <section className="glass-card"><p role={error?'alert':undefined}>{error || t('Loading conversation…')}</p><Link to="/support">{t('Support')}</Link></section>;
  const restricted=data.state.restricted_until && new Date(data.state.restricted_until)>new Date();
  const readOnly=data.closed || restricted;
  return <section className="group-chat glass-card">
    <header className="comm-section-heading"><div><h2>{data.room.name}</h2><p>{data.members.length} {t('Members')}</p></div>
      <button className="btn btn-secondary" onClick={()=>act(()=>api.put(`${base}/state`,{muted:!data.state.muted}))}>{t(data.state.muted?'Unmute conversation':'Mute conversation')}</button></header>
    {error && <p className="error-message" role="alert">{error}</p>}
    {data.pins.length>0 && <div className="chat-pins">{data.pins.map(p=><a key={p.message_id} href={`#message-${p.message_id}`} onClick={event=>{if(!document.getElementById(`message-${p.message_id}`)){event.preventDefault();setError('Load older messages to view this pinned announcement.');}}}>📌 {p.body}</a>)}</div>}
    <div className="chat-history" ref={scroll} aria-label={t('Chat & Updates')} onScroll={()=>{const box=scroll.current;follow.current=box.scrollHeight-box.scrollTop-box.clientHeight<48;markVisible();}}>
      {hasMore && <button className="btn btn-secondary" disabled={busy} onClick={older}>{t('Load older messages')}</button>}
      {!messages.length && <p>{t('No messages yet. Start the conversation.')}</p>}
      {messages.map(message=>{
        const own=Number(message.sender_id)===Number(data.userId);
        const editable=own && Date.now()-new Date(message.created_at).getTime()<900000;
        return <article id={`message-${message.message_id}`} className={`chat-message ${own?'chat-own':''} chat-${message.kind.toLowerCase()}`} key={message.message_id}>
          <div className="chat-message-meta"><strong>{message.kind==='SYSTEM'?t('Official update'):message.sender_name}</strong>
            {message.kind==='ANNOUNCEMENT' && <span>{t('Organizer announcement')}</span>}
            <time>{new Date(message.created_at).toLocaleString(locale==='en'?'en-IN':`${locale}-IN`,{timeZone:'Asia/Kolkata'})}</time>{message.edited_at && <small>{t('Edited')}</small>}</div>
          {message.reply_to && <blockquote>{message.reply_sender}: {message.reply_deleted_at?t('Message deleted'):message.reply_body}</blockquote>}
          <p className="chat-text">{message.deleted_at?t('Message deleted'):message.body}</p>
          {!message.deleted_at && <div className="comm-actions chat-message-actions">
            {!readOnly && <button onClick={()=>{setReply(message);setEditing(null);}}>{t('Reply')}</button>}
            {!readOnly && message.kind!=='SYSTEM' && <>
              {editable && <button onClick={()=>{setEditing(message.message_id);setBody(message.body);setReply(null);setPreview(null);}}>{t('Edit')}</button>}
              {(editable||data.organizer) && <button onClick={()=>{if(window.confirm('Delete this message?'))act(()=>api.delete(`${base}/messages/${message.message_id}`));}}>{t('Delete')}</button>}
            </>}
            {data.organizer && message.kind==='ANNOUNCEMENT' && !readOnly && <button onClick={()=>act(()=>api.put(`${base}/messages/${message.message_id}/pin`,{pinned:!message.pinned}))}>{t(message.pinned?'Unpin':'Pin')}</button>}
            {Boolean(message.requires_ack) && <><button disabled={Boolean(message.acknowledged)||busy} onClick={()=>act(()=>api.post(`${base}/messages/${message.message_id}/acknowledge`))}>{t(message.acknowledged?'Acknowledged':'I’ve read this')}</button>
              {data.organizer && <button onClick={()=>act(async()=>setAcknowledgements((await api.get(`${base}/messages/${message.message_id}/acknowledgements`)).data))}>{t('Acknowledgements')} ({message.acknowledgement_count})</button>}</>}
          </div>}
          {Boolean(message.requires_ack) && !message.deleted_at && <small>{t('Reading this announcement does not accept changes to financial terms.')}</small>}
        </article>;
      })}
    </div>
    {readOnly?<p>{t(data.closed?'This conversation is read-only.':'Posting is temporarily restricted. Reading and payments remain available.')} {restricted && <>{data.state.restriction_reason} · {new Date(data.state.restricted_until).toLocaleString()}</>} <Link to="/support">{t('Support')}</Link></p>:
      <form className="chat-composer" onSubmit={submit}>
        {(reply||editing) && <p>{t(editing?'Edit':'Reply')}: {reply?.sender_name} <button type="button" onClick={()=>{setReply(null);setEditing(null);setBody('');}}>{t('Cancel')}</button></p>}
        <textarea className="form-input" rows={3} placeholder={t('Write a message…')} aria-label={t('Write a message…')} required maxLength={4000} value={body} onChange={e=>{setBody(e.target.value);setPreview(null);}}/>
        {data.organizer&&!editing && <div className="chat-options">
          <label><input type="checkbox" checked={announcement} onChange={e=>{setAnnouncement(e.target.checked);if(!e.target.checked){setSms(false);setAck(false);}}}/>{t('Announcement')}</label>
          {announcement && <><label><input type="checkbox" checked={ack} onChange={e=>setAck(e.target.checked)}/>{t('Ask members to acknowledge')}</label>
            <label><input type="checkbox" checked={sms} onChange={e=>setSms(e.target.checked)}/>{t('Send an SMS alert')}</label></>}
        </div>}
        <button className="btn btn-primary" disabled={busy||!body.trim()}>{t(busy?'Sending…':sms&&!editing?'Preview recipients':editing?'Save':'Send')}</button>
      </form>}
    {preview && <section className="comm-preview"><h3>{t('Preview recipients')} ({preview.recipientCount})</h3><p className="chat-text">{body}</p><p>{preview.recipients.map(m=>m.name).join(', ')}</p>
      <p>{t('SMS contains a link to this update. Delivery requires a connected SMS service and a verified phone.')}</p><button className="btn btn-primary" disabled={busy} onClick={()=>send(preview.confirmation)}>{t('Confirm and send')}</button></section>}
    {data.organizer && !data.closed && <details className="chat-moderation"><summary>{t('Members')}</summary>{data.members.filter(m=>Number(m.user_id)!==Number(data.userId)).map(m=><div className="comm-section-heading" key={m.user_id}><span>{m.name}</span>
      {m.restricted_until && new Date(m.restricted_until)>new Date()?<button className="btn btn-secondary" onClick={()=>act(()=>api.put(`${base}/members/${m.user_id}/restriction`,{until:null}))}>{t('Restore posting')}</button>:
        <button className="btn btn-secondary" onClick={()=>{setModeration(m);setReason('');setUntil('');}}>{t('Restrict posting')}</button>}</div>)}</details>}
    {moderation && <form className="comm-preview" onSubmit={e=>{e.preventDefault();act(async()=>{await api.put(`${base}/members/${moderation.user_id}/restriction`,{reason,until:new Date(until).toISOString()});setModeration(null);});}}>
      <h3>{moderation.name}</h3><label>{t('Reason')}<input className="form-input" value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} required/></label>
      <label>{t('Restriction ends')}<input className="form-input" type="datetime-local" value={until} onChange={e=>setUntil(e.target.value)} required/></label><div className="comm-actions"><button className="btn btn-primary" disabled={busy}>{t('Save')}</button><button type="button" className="btn btn-secondary" onClick={()=>setModeration(null)}>{t('Cancel')}</button></div>
    </form>}
    {acknowledgements && <section className="comm-preview"><h3>{t('Acknowledgements')}</h3>{acknowledgements.map(a=><p key={a.user_id}>{a.name} · {new Date(a.acknowledged_at).toLocaleString()}</p>)}<button onClick={()=>setAcknowledgements(null)}>{t('Cancel')}</button></section>}
  </section>;
}
