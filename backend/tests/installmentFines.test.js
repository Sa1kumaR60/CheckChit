const {test}=require('node:test');
const assert=require('node:assert/strict');
const F=require('../services/installmentFines');
const C=require('../services/chitCalendar');
const rules=F.validate({blocks:[{days:5,amount:100},{days:5,amount:200},{days:6,amount:300}],monthly_amount:500});
const chit={start_date:'2026-10-01',late_fee_rate:0.02};
test('current-month blocks replace each other; monthly fine replaces blocks',()=>{
 for(const [date,fine] of [['2026-10-15',0],['2026-10-16',100],['2026-10-20',100],['2026-10-21',200],['2026-10-26',300],['2026-10-31',300],['2026-11-01',500],['2026-12-01',1000]]) assert.equal(F.calculate(chit,1,date,1000,rules).lateFee,fine,date);
 assert.equal(F.calculate(chit,2,'2026-11-16',1000,rules).lateFee,100);
 assert.equal(F.calculate(chit,2,'2026-12-01',1000,rules).lateFee,500);
});
test('short months and year boundaries preserve fine ages',()=>{
 assert.equal(F.calculate({start_date:'2028-02-01'},1,'2028-02-29',1000,rules).lateFee,300);
 assert.equal(F.calculate({start_date:'2026-12-01'},1,'2027-01-01',1000,rules).lateFee,500);
 assert.equal(C.nextDay('2028-02-29'),'2028-03-01');
});
test('invalid blocks and monetary values are rejected',()=>{
 for(const input of [{blocks:[]},{blocks:[{days:15,amount:100}],monthly_amount:500},{blocks:[{days:16,amount:-1}],monthly_amount:500},{blocks:[{days:16,amount:1.001}],monthly_amount:500},{blocks:[{days:16,amount:100}],monthly_amount:''}]) assert.throws(()=>F.validate(input));
});
