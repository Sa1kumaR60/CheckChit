const { getInstallmentDueDate, calculateLateFee, roundCurrency } = require('../utils/chitCalculations');
const { dateKey } = require('./chitCalendar');
const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
function validate(input) {
  if (!input || !Array.isArray(input.blocks) || !input.blocks.length) fail('Provide fine blocks covering late days 1 through 16.');
  const money = value => {
    if (!['number','string'].includes(typeof value) || String(value).trim()==='') fail('Fine amount is required.');
    const n=Number(value);
    if (!Number.isFinite(n) || n<0 || n>9999999 || Math.abs(n*100-Math.round(n*100))>0.00001) fail('Fine amounts must be non-negative rupees with at most two decimals.');
    return n;
  };
  let next=1;
  const blocks=input.blocks.map(b=>{
    const days=Number(b.days);
    if (!Number.isInteger(days)||days<1||days>16) fail('Each block must contain 1 to 16 whole days.');
    const block={days,amount:money(b.amount)}; next+=days; return block;
  });
  if(next!==17) fail('Fine block lengths must total 16 days (the 16th through 31st).');
  const validated = { blocks, monthly_amount: money(input.monthly_amount) };
  if (input.prorate_on_partial === true) validated.prorate_on_partial = true;
  return validated;
}
async function policy(db,chitId) {
  const [[row]]=await db.query('SELECT policy_json FROM installment_fine_policies WHERE chit_id=?',[chitId]);
  return row ? (typeof row.policy_json==='string'?JSON.parse(row.policy_json):row.policy_json) : null;
}
async function save(db,chitId,input) {
  const rules=validate(input);
  await db.query('INSERT INTO installment_fine_policies(chit_id,policy_json) VALUES(?,?) ON DUPLICATE KEY UPDATE policy_json=VALUES(policy_json)',[chitId,JSON.stringify(rules)]);
}
function calculate(chit,month,date,amount,rules) {
  if(!rules) return calculateLateFee({amountDue:amount,dueDate:getInstallmentDueDate(chit.start_date,month),paidAt:date,lateFeeRate:chit.late_fee_rate});
  const index=d=>{const [y,m]=dateKey(d).split('-').map(Number);return y*12+m;};
  const age=index(date)-index(chit.start_date)-month+1;
  let fine=0;
  if(age>0) fine=roundCurrency(rules.monthly_amount*age);
  else if(age===0) {
    const lateDay=Number(date.slice(8))-15;
    let end=0;
    for(const block of rules.blocks) {end+=block.days;if(lateDay>0&&lateDay<=end){fine=block.amount;break;}}
  }
  return {lateFee:fine,totalPayable:roundCurrency(amount+fine),paymentStatus:age>0||(age===0&&Number(date.slice(8))>15)?'LATE_PAYMENT':'PAID_ON_TIME'};
}
function calculateForOutstanding({ chit, month, date, remainingOverduePrincipal, fullPrincipal, rules }) {
  const remaining = Math.max(0, Number(remainingOverduePrincipal || 0));
  if (remaining <= 0) {
    return { lateFee: 0, totalPayable: 0, paymentStatus: 'PAID_ON_TIME' };
  }
  if (!rules) {
    return calculate(chit, month, date, remaining, null);
  }
  const base = calculate(chit, month, date, remaining, rules);
  if (rules.prorate_on_partial === true && Number(fullPrincipal) > 0 && remaining < Number(fullPrincipal)) {
    const prorated = roundCurrency(base.lateFee * (remaining / Number(fullPrincipal)));
    return { ...base, lateFee: prorated, totalPayable: roundCurrency(remaining + prorated) };
  }
  return base;
}
module.exports={validate,policy,save,calculate,calculateForOutstanding};
