const {test}=require('node:test');
const assert=require('node:assert/strict');
const {getInstallmentDueDate}=require('../utils/chitCalculations');
const {reminderStage}=require('../services/notificationJobs');
const {paise}=require('../services/walletTransfers');
const {render}=require('../services/notificationEvents');
test('due dates clamp to month end and include leap years',()=>{
  assert.equal(getInstallmentDueDate('2028-01-31',2),'2028-02-29');
  assert.equal(getInstallmentDueDate('2027-01-31',2),'2027-02-28');
  assert.equal(getInstallmentDueDate('2027-12-31',3),'2028-02-29');
});
test('reminders use India dates, the agreed windows, and the grace period',()=>{
  assert.equal(reminderStage('2026-10-08',5,new Date('2026-10-04T19:00:00Z')),'D3');
  assert.equal(reminderStage('2026-10-08',5,new Date('2026-10-14T04:00:00Z')),'OVERDUE');
  assert.equal(reminderStage('2026-10-08',5,new Date('2026-10-09T04:00:00Z')),null);
});
test('money rejects fractional paise, negative and nonfinite amounts',()=>{
  for(const v of [-1,NaN,Infinity,'1e3','1.001',' 2',null])assert.throws(()=>paise(v));
  assert.equal(paise('105.25'),10525);
});
test('system templates preserve exact amount and reference in all languages',()=>{
  for(const locale of ['en','te','hi']){
    const message=render('PAYMENT',{group:'Example',month:2,amount:'100.25',reference:41},locale);
    assert.ok(message.includes('100.25'));assert.ok(message.includes('41'));assert.ok(!message.includes('{'));
  }
});
