import {test,expect} from '@playwright/test';

// Browser interaction tests use isolated API fixtures. Real transactions and
// authorization are covered separately by the MySQL and HTTP backend suites.
async function setup(page,{admin=false,history=false,failFirstSend=false}={}) {
  const state={language:'en',posts:[],reads:[],previewed:false,hasFailed:false,acked:false,muted:false};
  const userId=admin?1:2;
  const messages=history?Array.from({length:51},(_,i)=>({message_id:i+1,chit_id:7,sender_id:1,sender_name:'Organizer',kind:'MESSAGE',body:`Earlier message ${i+1}`,created_at:new Date().toISOString()})):
    [{message_id:1,chit_id:7,sender_id:1,sender_name:'Organizer',kind:'ANNOUNCEMENT',body:'Please read the monthly update.',requires_ack:1,acknowledgement_count:0,created_at:new Date().toISOString()}];
  await page.addInitScript(({admin,userId})=>{sessionStorage.setItem('token','isolated-communications-test');sessionStorage.setItem('user',JSON.stringify({user_id:userId,role:admin?'ADMIN':'MEMBER'}));localStorage.removeItem('chit_language');},{admin,userId});
  await page.route(url=>url.pathname.startsWith('/api/'),async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname,method=req.method();
    const json=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    const body=()=>req.postDataJSON() || {};
    if(path==='/api/connection')return json({available:true,authenticated:true});
    if(path==='/api/notifications/preferences') {if(method==='PUT')state.language=body().language;return json({language:state.language,routineSms:1,phoneVerified:0,smsAvailable:false});}
    if(path==='/api/notifications/summary')return json({unread:1});
    if(path==='/api/chats')return json([{chit_id:7,name:'Monthly members chat',unread:1,muted:state.muted}]);
    if(path==='/api/chits/7')return json({chit:{chit_id:7,admin_id:1,group_name:'Monthly chit',type:'AUCTION'},members:[],payments:[],auctions:[],slots:[],monthlyRules:[]});
    if(path==='/api/chats/7' && method==='GET') {
      const before=Number(url.searchParams.get('before')) || Infinity;
      const eligible=messages.filter(m=>m.message_id<before),batch=eligible.slice(-50).map(m=>({...m,acknowledged:state.acked}));
      return json({room:{name:'Monthly members chat'},messages:batch,pins:[],state:{muted:state.muted},members:[{user_id:1,name:'Organizer'},{user_id:2,name:'Member'}],organizer:admin,userId,closed:false,hasMore:eligible.length>batch.length});
    }
    if(path==='/api/chats/7/state') {if(body().lastReadId)state.reads.push(body().lastReadId);if(typeof body().muted==='boolean')state.muted=body().muted;return json({success:true});}
    if(path==='/api/chats/7/preview') {state.previewed=true;return json({recipients:[{user_id:1,name:'Organizer'},{user_id:2,name:'Member'}],recipientCount:2,confirmation:'preview-bound-to-message-and-members'});}
    if(path==='/api/chats/7/messages') {
      state.posts.push(body());
      if(failFirstSend&&!state.hasFailed){state.hasFailed=true;return json({message:'Temporary connection failure. Retry.'},503);}
      const id=messages.at(-1).message_id+1;messages.push({message_id:id,sender_id:userId,sender_name:admin?'Organizer':'Member',kind:body().announcement?'ANNOUNCEMENT':'MESSAGE',body:body().body,created_at:new Date().toISOString()});return json({message_id:id});
    }
    if(path.endsWith('/acknowledge')){state.acked=true;return json({success:true});}
    if(path==='/api/notifications')return json([{notification_id:1,type:'SECURITY_ALERT',message:state.language==='te'?'మీ ఖాతాలో భద్రతా సమాచారం ఉంది.':'Your account has a security update.',created_at:new Date().toISOString(),is_read:0,sms_status:'UNAVAILABLE',sms_failure:'SMS_NOT_CONFIGURED',action_url:'/security'}]);
    if(path==='/api/notifications/1/read')return json({success:true});
    if(path==='/api/wallets/me')return json({wallet:{balance:1000,held_balance:105},transactions:[],transfers:[{transfer_id:'test-transfer',destination:'anyone@upi',recipient_name:'Any recipient',amount:100,fee:5,status:'REVIEW',created_at:new Date().toISOString()}],funding:[]});
    if(path==='/api/wallets/capabilities')return json({funding:false,transfers:false,testCredits:false});
    if(path==='/api/auth/confirm-action')return json({confirmation:'isolated-sensitive-confirmation'});
    return json({});
  });
  return state;
}

test('chat retries preserve the message reference and acknowledgements do not accept financial terms',async({page})=>{
  const state=await setup(page,{failFirstSend:true});await page.goto('/chits/7?tab=chat');
  await expect(page.getByRole('heading',{name:'Monthly members chat'})).toBeVisible();
  await expect(page.getByText('Reading this announcement does not accept changes to financial terms.')).toBeVisible();
  await page.getByRole('button',{name:'I’ve read this',exact:true}).click();await expect(page.getByRole('button',{name:'Acknowledged',exact:true})).toBeDisabled();
  await page.getByRole('textbox',{name:'Write a message…'}).fill('My monthly question');await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect(page.getByRole('alert')).toHaveText('Temporary connection failure. Retry.');await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect(page.getByText('My monthly question',{exact:true})).toBeVisible();expect(state.posts).toHaveLength(2);expect(state.posts[0].clientKey).toBe(state.posts[1].clientKey);
});

test('loading full earlier history stays exhausted after polling refresh',async({page})=>{
  await setup(page,{history:true});await page.goto('/chits/7?tab=chat');
  await page.getByRole('button',{name:'Load older messages'}).click();
  await expect(page.getByRole('button',{name:'Load older messages'})).toHaveCount(0);await page.waitForTimeout(4500);
  await expect(page.getByRole('button',{name:'Load older messages'})).toHaveCount(0);await expect(page.getByText('Earlier message 1',{exact:true})).toBeAttached();
});

test('organizer previews announcement recipients before requesting SMS',async({page})=>{
  const state=await setup(page,{admin:true});await page.goto('/chits/7?tab=chat');
  await page.getByRole('textbox',{name:'Write a message…'}).fill('The next group update.');await page.getByLabel('Announcement',{exact:true}).check();await page.getByLabel('Send an SMS alert').check();
  await page.getByRole('button',{name:'Preview recipients'}).click();await expect(page.getByRole('heading',{name:'Preview recipients (2)'})).toBeVisible();expect(state.posts).toHaveLength(0);
  await page.getByRole('button',{name:'Confirm and send'}).click();await expect(page.getByText('The next group update.',{exact:true})).toBeVisible();
  expect(state.previewed).toBe(true);expect(state.posts[0].confirmation).toBe('preview-bound-to-message-and-members');expect(state.posts[0].sms).toBe(true);
});

test('mobile language selection persists and SMS availability remains truthful',async({page})=>{
  await page.setViewportSize({width:390,height:844});const state=await setup(page);await page.goto('/notifications');
  await expect(page.getByText('Service not connected',{exact:false})).toBeVisible();await page.getByRole('combobox',{name:'Change language'}).selectOption('te');
  await expect(page.getByRole('heading',{name:'నోటిఫికేషన్లు'})).toBeVisible();expect(state.language).toBe('te');await page.reload();await expect(page.getByRole('heading',{name:'నోటిఫికేషన్లు'})).toBeVisible();
  await page.screenshot({path:'../.artifacts/communications-mobile.png',fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});

test('wallet shows reservations and disables unavailable funding and transfer services',async({page})=>{
  await setup(page);await page.goto('/wallet');await expect(page.getByText('Transfers in progress: ₹105.00')).toBeVisible();
  await expect(page.getByText('Online wallet funding is not available yet.')).toBeVisible();await expect(page.getByText('Bank and UPI transfers are not available yet.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Confirm transfer'})).toHaveCount(0);await page.screenshot({path:'../.artifacts/communications-wallet.png',fullPage:true});
  await expect(page.getByRole('button',{name:'Review transfer'})).toBeDisabled();
});
