// Pure rules shared by payment, auction and payout paths. Money is calculated in paise.
const money = value => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 9999999999) throw new Error('Invalid money amount');
  return Math.round(n * 100);
};
const rupees = value => value / 100;
const dateKey = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  ? value : new Date(value).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const monthIndex = date => { const [y, m] = dateKey(date).split('-').map(Number); return y * 12 + m - 1; };
const monthDate = (start, installment, day = 1) => {
  const m = monthIndex(start) + installment - 1;
  return `${Math.floor(m / 12)}-${String(m % 12 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};
function validateRules(input = {}) {
  const ranges = input.fine_ranges || [{ from: 1, to: 31, amount: 0 }];
  let next = 1;
  if (!Array.isArray(ranges) || !ranges.length) throw new Error('Fine ranges must cover days 1 through 31');
  for (const r of ranges) {
    if (!Number.isInteger(Number(r.from)) || !Number.isInteger(Number(r.to)) || Number(r.from) !== next || Number(r.to) < next || Number(r.to) > 31) throw new Error('Fine ranges must be consecutive, covering days 1 through 31');
    money(r.amount); next = Number(r.to) + 1;
  }
  if (next !== 32) throw new Error('Fine ranges must cover days 1 through 31');
  const rules = { fine_ranges: ranges, monthly_fine: rupees(money(input.monthly_fine || 0)) };
  for (const [key, fallback] of Object.entries({ reconnect_minutes: 5, stable_minutes: 5, final_minutes: 3 })) {
    const n = Number(input[key] ?? fallback);
    if (!Number.isInteger(n) || n < 1 || n > 120) throw new Error('Auction timers must be whole minutes between 1 and 120');
    rules[key] = n;
  }
  return rules;
}
function fineFor(start, installment, today, rules) {
  const age = monthIndex(today) - (monthIndex(start) + installment - 1);
  if (age <= 0) return 0;
  if (age >= 2) return rupees(money(rules.monthly_fine) * (age - 1));
  const day = Number(dateKey(today).slice(8));
  return rupees(money(rules.fine_ranges.find(r => day >= Number(r.from) && day <= Number(r.to))?.amount || 0));
}
function openCount(chit, today) {
  if (dateKey(today) < dateKey(chit.start_date)) return 0;
  return Math.max(0, Math.min(Number(chit.duration_months), monthIndex(today) - monthIndex(chit.start_date) + 1));
}
function bidMinimum(chit, current, increment) {
  return current ? rupees(money(current.discount_amount) + money(increment)) : rupees(Math.round(money(chit.chit_value) * Number(chit.admin_commission_rate)));
}
function allocation(chit, discount, recipients) {
  const gross = money(chit.chit_value), commission = Math.round(gross * Number(chit.admin_commission_rate)), d = money(discount);
  if (d < commission || d > gross) throw new Error('Discount must cover commission and cannot exceed the chit value');
  const pool = d - commission, count = recipients.length;
  if (!count && pool) throw new Error('No eligible members for discount distribution');
  return { prize: rupees(gross - d), commission: rupees(commission), distributions: recipients.map((id, i) => ({ member_id: id, amount: rupees(Math.floor(pool / count) + (i < pool % count ? 1 : 0)) })) };
}
module.exports = { money, rupees, dateKey, monthIndex, monthDate, validateRules, fineFor, openCount, bidMinimum, allocation };
