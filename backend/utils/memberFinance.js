const { summary } = require('../services/groupFinance');
const getMemberFinancialSummary = summary;
async function getChitFinancialOverview(db, chit, members) {
  return Promise.all(members.map(async member => ({...member, summary: await summary(db,chit,member.member_id || member.user_id)})));
}
module.exports = {getMemberFinancialSummary,getChitFinancialOverview};
