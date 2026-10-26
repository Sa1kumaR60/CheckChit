const migrate = async db => {
  await db.query(`CREATE TABLE IF NOT EXISTS admin_test_dates (admin_id INT PRIMARY KEY, test_date DATE NOT NULL)`);
  await db.query(`CREATE TABLE IF NOT EXISTS installment_fine_policies (chit_id INT PRIMARY KEY, policy_json JSON NOT NULL, CONSTRAINT fk_installment_fines_chit FOREIGN KEY(chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE)`);
};
module.exports={migrate};
if(require.main===module){require('dotenv').config();const db=require('../db');migrate(db.promise()).then(()=>console.log('Fine and calendar tables ready. Existing group terms preserved.')).catch(e=>{console.error(e.code||e.message);process.exitCode=1;}).finally(()=>db.end());}
