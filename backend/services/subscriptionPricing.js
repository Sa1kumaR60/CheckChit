const fail = message => { throw Object.assign(new Error(message), {status:400}); };
function terms(months, value) {
  months=Number(months); value=Number(value);
  if(!Number.isInteger(months)||months<1||months>600) fail('Duration must be 1 to 600 months.');
  if(!Number.isFinite(value)||value<=0||value>9999999999||Math.abs(value*100-Math.round(value*100))>0.001) fail('Enter a valid positive chit value with at most two decimals.');
  return {months,value,slabs:Math.ceil(Math.round(value*100)/10000000)};
}
function initial(months,value){const t=terms(months,value);return {...t,durationFee:t.months*50,valueFee:t.slabs*50,total:t.months*50+t.slabs*50,currency:'INR',version:1};}
function change(oldMonths,oldValue,months,value){const before=terms(oldMonths,oldValue),after=terms(months,value);const durationFee=Math.max(0,after.months-before.months)*100,valueFee=Math.max(0,after.slabs-before.slabs)*100;return {...after,durationFee,valueFee,total:durationFee+valueFee,currency:'INR',version:1};}
module.exports={initial,change};
