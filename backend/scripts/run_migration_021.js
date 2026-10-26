const statements=[
 `CREATE TABLE IF NOT EXISTS fixed_payout_deductions(
 id INT AUTO_INCREMENT PRIMARY KEY,payout_id INT NOT NULL,chit_id INT NOT NULL,member_id INT NOT NULL,
 installment_number INT NOT NULL,principal DECIMAL(12,2) NOT NULL,fine DECIMAL(12,2) NOT NULL,
 UNIQUE KEY uq_fixed_offset(payout_id,member_id,installment_number),INDEX(chit_id,member_id),
 FOREIGN KEY(payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE)`,
 `CREATE TABLE IF NOT EXISTS fixed_payout_funding(
 payout_id INT PRIMARY KEY,chit_id INT NOT NULL,admin_id INT NOT NULL,amount DECIMAL(12,2) NOT NULL,
 repaid DECIMAL(12,2) NOT NULL DEFAULT 0,
 FOREIGN KEY(payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE)`,
 `CREATE TABLE IF NOT EXISTS fixed_payout_receipts(
 payout_id INT PRIMARY KEY,receipt_json JSON NOT NULL,
 FOREIGN KEY(payout_id) REFERENCES fixed_chit_payouts(payout_id) ON DELETE CASCADE)`
];
const migrate=async db=>{for(const s of statements)await db.query(s);};
module.exports={migrate,statements};
if(require.main===module){require('dotenv').config();const db=require('../db');migrate(db.promise()).then(()=>console.log('Fixed payout accounting tables ready.')).catch(e=>{console.error(e.code||e.message);process.exitCode=1;}).finally(()=>db.end());}
