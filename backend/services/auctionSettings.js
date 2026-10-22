const defaults={reconnect_minutes:5,stable_minutes:5,final_minutes:3};
function validate(input=defaults) {
  const result={};
  for(const key of Object.keys(defaults)) {
    const n=Number(input[key] ?? defaults[key]);
    if(!Number.isInteger(n)||n<1||n>120) throw Object.assign(new Error('Auction timers must be whole minutes from 1 to 120.'),{status:400});
    result[key]=n;
  }
  return result;
}
async function load(db,chitId) {
  const [[row]]=await db.query('SELECT settings_json FROM auction_settings WHERE chit_id=?',[chitId]);
  return row ? validate(typeof row.settings_json==='string'?JSON.parse(row.settings_json):row.settings_json) : {...defaults};
}
async function save(db,chitId,input) {
  await db.query('INSERT INTO auction_settings(chit_id,settings_json) VALUES(?,?) ON DUPLICATE KEY UPDATE settings_json=VALUES(settings_json)',[chitId,JSON.stringify(validate(input))]);
}
module.exports={validate,load,save};
