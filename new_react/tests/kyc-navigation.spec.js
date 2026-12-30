import { test, expect } from '@playwright/test';

for (const cancel of [false, true]) {
 test(`local KYC keeps the app document and account on ${cancel ? 'cancel' : 'success'}`, async ({ page }) => {
  await page.addInitScript(() => {
   window.documentMarker = Math.random();
   if (!sessionStorage.getItem('fixture')) {
    sessionStorage.setItem('fixture','1');
    sessionStorage.setItem('token','kyc-session');
    sessionStorage.setItem('user',JSON.stringify({id:1,role:'MEMBER'}));
   }
  });
  let callbackAuth;
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
   const p = new URL(route.request().url()).pathname;
   let body = {};
   if(p==='/api/connection') body={available:true,authenticated:true};
   if(p==='/api/profile') body={user:{user_id:1,name:'KYC tester',role:'MEMBER'},wallet:{balance:0}};
   if(p==='/api/profile/kyc/status') body={kyc:{mode:'SIMULATED',status:'NOT_STARTED'},history:[]};
   if(p==='/api/chats') body=[];
   if(p==='/api/profile/kyc/initiate') body={mode:'SIMULATED',redirectUrl:'http://localhost:5173/kyc/simulator?state=test-state'};
   if(p==='/api/profile/kyc/simulate') body={state:'test-state',code:'test-code'};
   if(p==='/api/profile/kyc/callback') {
    callbackAuth=route.request().headers().authorization;
    body={mode:'SIMULATED',status:cancel?'CANCELLED':'VERIFIED'};
   }
   await route.fulfill({json:body});
  });
  await page.goto('/profile?tab=kyc');
  const marker=await page.evaluate(()=>window.documentMarker);
  await page.getByRole('button',{name:'Start local KYC simulation'}).click();
  await expect(page.getByRole('heading',{name:'Local KYC simulator'})).toBeVisible();
  expect(await page.evaluate(()=>window.documentMarker)).toBe(marker);
  if(cancel) await page.getByRole('button',{name:'Cancel consent'}).click();
  else {
   await page.getByRole('checkbox').check();
   await page.getByRole('button',{name:'Share fictional evidence'}).click();
  }
  await expect(page.getByRole('heading',{name:cancel?'Verification incomplete':'Simulation passed'})).toBeVisible();
  expect(callbackAuth).toBe('Bearer kyc-session');
  await page.getByRole('button',{name:'Go to my KYC page'}).click();
  await expect(page.getByRole('heading',{name:'KYC identity verification'})).toBeVisible();
  expect(await page.evaluate(()=>window.documentMarker)).toBe(marker);
 });
}

