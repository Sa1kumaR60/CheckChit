const statements=[
`CREATE TABLE IF NOT EXISTS auction_settings(chit_id INT PRIMARY KEY,settings_json JSON NOT NULL,FOREIGN KEY(chit_id) REFERENCES chits(chit_id) ON DELETE CASCADE)`,
`CREATE TABLE IF NOT EXISTS auction_sessions(auction_id INT PRIMARY KEY,increment_amount DECIMAL(12,2) NOT NULL,rules_json JSON NOT NULL,mode VARCHAR(20) NOT NULL DEFAULT 'MANUAL',heartbeat_at DATETIME(3) NOT NULL,deadline_at DATETIME(3) NULL,released_at DATETIME(3) NULL,release_json JSON NULL,FOREIGN KEY(auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE)`,
`CREATE TABLE IF NOT EXISTS auction_offers(id INT AUTO_INCREMENT PRIMARY KEY,auction_id INT NOT NULL,member_id INT NOT NULL,discount_amount DECIMAL(12,2) NOT NULL,cancelled_reason VARCHAR(255) NULL,created_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3),INDEX(auction_id,id),FOREIGN KEY(auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE)`,
`CREATE TABLE IF NOT EXISTS auction_exits(auction_id INT NOT NULL,member_id INT NOT NULL,PRIMARY KEY(auction_id,member_id),FOREIGN KEY(auction_id) REFERENCES auctions(auction_id) ON DELETE CASCADE)`];
const migrate=async db=>{for(const statement of statements) await db.query(statement);};
module.exports={migrate,statements};
if(require.main===module){require('dotenv').config();const db=require('../db');migrate(db.promise()).then(()=>console.log('Auction bidding tables ready.')).catch(e=>{console.error(e.code||e.message);process.exitCode=1;}).finally(()=>db.end());}
