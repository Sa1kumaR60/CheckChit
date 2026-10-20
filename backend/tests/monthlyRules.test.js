const test=require('node:test'),assert=require('node:assert/strict');
const R=require('../services/monthlyRules');
const config=R.validateRules({fine_ranges:[{from:1,to:5,amount:100},{from:6,to:31,amount:200}],monthly_fine:500});
test('replacement fine blocks and independent monthly ages',()=>{
 for(const [date,expected] of [['2026-10-31',0],['2026-11-01',100],['2026-11-05',100],['2026-11-06',200],['2026-11-30',200],['2026-12-01',500],['2027-01-01',1000]]) assert.equal(R.fineFor('2026-10-01',1,date,config),expected);
 assert.equal(R.fineFor('2026-10-01',2,'2026-12-01',config),100);
});
test('installments stay bounded and respect starting date',()=>{
 const chit={start_date:'2026-10-10',duration_months:2};
 assert.equal(R.openCount(chit,'2026-10-09'),0);assert.equal(R.openCount(chit,'2026-10-10'),1);assert.equal(R.openCount(chit,'2026-11-01'),2);assert.equal(R.openCount(chit,'2030-01-01'),2);
 assert.equal(R.monthDate('2026-12-15',2),'2027-01-01');
});
test('minimum increments accept arbitrary larger amounts without step multiples',()=>{
 const c={chit_value:100000,admin_commission_rate:0.04};assert.equal(R.bidMinimum(c,null,100),4000);
 assert.equal(R.bidMinimum(c,{discount_amount:20101},100),20201);
});
test('commission comes out of discount and every paise is allocated',()=>{
 const result=R.allocation({chit_value:100000,admin_commission_rate:0.04},30000,[2,3,4]);
 assert.equal(result.prize,70000);assert.equal(result.commission,4000);
 assert.equal(result.distributions.reduce((s,d)=>s+R.money(d.amount),0),2600000);
 assert.equal(R.allocation({chit_value:100000,admin_commission_rate:0.04},4000,[2]).prize,96000);
});
test('reject malformed ranges, negative money and impossible discounts',()=>{
 assert.throws(()=>R.validateRules({fine_ranges:[{from:2,to:31,amount:100}]}));
 assert.throws(()=>R.money(-1));assert.throws(()=>R.money(NaN));
 assert.throws(()=>R.allocation({chit_value:100000,admin_commission_rate:.04},3000,[2]));
});
