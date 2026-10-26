const { JOINED_STATUSES, language, hash } = require('./communicationPolicy');

const templates = {
  INVITATION: ['You have an invitation to {group}. Review the terms and accept or decline within seven days.', '{group}లో చేరేందుకు ఆహ్వానం వచ్చింది. నిబంధనలు చూసి ఏడు రోజుల్లో అంగీకరించండి లేదా తిరస్కరించండి.', '{group} में शामिल होने का निमंत्रण मिला है। शर्तें देखकर सात दिनों में स्वीकार या अस्वीकार करें।'],
  INVITATION_ACCEPTED: ['Membership confirmed for {group}.', '{group}లో సభ్యత్వం నిర్ధారించబడింది.', '{group} में सदस्यता की पुष्टि हो गई है।'],
  INVITATION_REJECTED: ['An invitation to {group} was declined.', '{group} ఆహ్వానం తిరస్కరించబడింది.', '{group} का निमंत्रण अस्वीकार किया गया।'],
  INVITATION_EXPIRED: ['An invitation to {group} has expired.', '{group} ఆహ్వానం గడువు ముగిసింది.', '{group} का निमंत्रण समाप्त हो गया।'],
  INVITATION_CANCELLED: ['An invitation to {group} was cancelled.', '{group} ఆహ్వానం రద్దు చేయబడింది.', '{group} का निमंत्रण रद्द किया गया।'],
  PAYMENT: ['Installment {month} for {group}: ₹{amount} paid from the member wallet. Reference {reference}.', '{group}, వాయిదా {month}: వాలెట్ నుండి ₹{amount} చెల్లించబడింది. సూచన {reference}.', '{group}, किस्त {month}: वॉलेट से ₹{amount} का भुगतान हुआ। संदर्भ {reference}।'],
  PAYOUT: ['₹{amount} credited to your wallet for {group}. Reference {reference}.', '{group} కోసం మీ వాలెట్‌కు ₹{amount} జమ అయింది. సూచన {reference}.', '{group} के लिए आपके वॉलेट में ₹{amount} जमा हुए। संदर्भ {reference}।'],
  WALLET: ['Wallet update: ₹{amount} credited. Reference {reference}.', 'వాలెట్ నవీకరణ: ₹{amount} జమ అయింది. సూచన {reference}.', 'वॉलेट अपडेट: ₹{amount} जमा हुए। संदर्भ {reference}।'],
  REMINDER: ['{group}, installment {month}: ₹{amount} outstanding. Due date: {due}.', '{group}, వాయిదా {month}: ₹{amount} బకాయి. గడువు: {due}.', '{group}, किस्त {month}: ₹{amount} बाकी हैं। देय तिथि: {due}।'],
  ANNOUNCEMENT: ['An important update from your organizer is available in {group}. Open the app to read it.', '{group}లో నిర్వాహకుని ముఖ్యమైన సమాచారం ఉంది. చదవడానికి యాప్ తెరవండి.', '{group} में आपके आयोजक का महत्वपूर्ण अपडेट है। पढ़ने के लिए ऐप खोलें।'],
  GROUP_UPDATE: ['{group}: {status}. Open the group for details.', '{group}: {status}. వివరాలకు గ్రూప్ తెరవండి.', '{group}: {status}। विवरण के लिए समूह खोलें।'],
  SECURITY_ALERT: ['Security alert: {detail}. If this was not you, secure your account or contact support.', 'భద్రతా హెచ్చరిక: {detail}. ఇది మీరు చేయకపోతే ఖాతాను సురక్షితం చేయండి లేదా సహాయాన్ని సంప్రదించండి.', 'सुरक्षा सूचना: {detail}। यदि यह आपने नहीं किया, तो खाता सुरक्षित करें या सहायता लें।'],
  TRANSFER: ['Transfer {reference}: {status}. Amount ₹{amount}; fee ₹{fee}. Open your wallet for details.', 'బదిలీ {reference}: {status}. మొత్తం ₹{amount}; రుసుము ₹{fee}. వివరాలకు వాలెట్ తెరవండి.', 'ट्रांसफर {reference}: {status}। राशि ₹{amount}; शुल्क ₹{fee}। विवरण के लिए वॉलेट खोलें।'],
  FUNDING: ['Wallet funding {reference}: {status}. Amount ₹{amount}.', 'వాలెట్ జమ {reference}: {status}. మొత్తం ₹{amount}.', 'वॉलेट जमा {reference}: {status}। राशि ₹{amount}।'],
  KYC_STATUS: ['Identity verification: {status}. Open your profile for details.', 'గుర్తింపు ధృవీకరణ: {status}. వివరాలకు మీ ప్రొఫైల్ తెరవండి.', 'पहचान सत्यापन: {status}। विवरण के लिए अपना प्रोफ़ाइल खोलें।'],
};
const translatedValues={
  COMPLETED:['పూర్తయింది','पूर्ण'],FAILED:['విఫలమైంది','विफल'],REVERSED:['తిరిగి జమ అయింది','वापस जमा हुआ'],Processing:['ప్రాసెసింగ్‌లో ఉంది','प्रक्रिया में'],VERIFIED:['ధృవీకరించబడింది','सत्यापित'],EXPIRED:['గడువు ముగిసింది','समाप्त'],CANCELLED:['రద్దు','रद्द'],
  'Simulation passed':['అనుకరణ పరీక్ష మాత్రమే పూర్తయింది','केवल अनुकरण परीक्षण सफल हुआ'],
  'Repeated unsuccessful sign-in attempts':['పదేపదే విఫలమైన లాగిన్ ప్రయత్నాలు','बार-बार असफल लॉगिन प्रयास'],
  'Successful sign-in from a new browser':['కొత్త బ్రౌజర్ నుండి విజయవంతమైన లాగిన్','नए ब्राउज़र से सफल लॉगिन'],
  'Your account password changed':['మీ ఖాతా పాస్‌వర్డ్ మారింది','आपके खाते का पासवर्ड बदला गया'],
  'All sessions signed out':['అన్ని సెషన్‌ల నుండి నిష్క్రమించారు','सभी सत्रों से साइन आउट किया गया'],
  'Registered phone verified':['నమోదు చేసిన ఫోన్ ధృవీకరించబడింది','पंजीकृत फ़ोन सत्यापित हुआ'],
  'Payout account details changed':['చెల్లింపు ఖాతా వివరాలు మారాయి','भुगतान खाते का विवरण बदला'],
  'Group activated':['గ్రూప్ ప్రారంభమైంది','समूह सक्रिय हुआ'], 'All scheduled payouts completed':['నిర్దేశించిన అన్ని చెల్లింపులు పూర్తయ్యాయి','सभी निर्धारित भुगतान पूरे हुए'],
  'Group settlement completed':['గ్రూప్ సెటిల్మెంట్ పూర్తయింది','समूह का निपटान पूरा हुआ'], 'Auction started':['వేలం ప్రారంభమైంది','नीलामी शुरू हुई'], 'Auction completed':['వేలం పూర్తయింది','नीलामी पूरी हुई'],
  'Organizer commission configured':['నిర్వాహకుని కమిషన్ నిర్ణయించబడింది','आयोजक का कमीशन तय हुआ'],
};
function render(type, payload, locale = 'en') {
  const index=['en','te','hi'].indexOf(language(locale));
  const text=templates[type]?.[index] || payload.message || type;
  return text.replace(/\{(\w+)\}/g,(_,key)=>{
    const value=String(payload[key] ?? '—');
    return ['status','detail'].includes(key)&&index>0 ? translatedValues[value]?.[index-1] || value : value;
  });
}
async function notify(connection, { userId, type, key, payload = {}, chitId = null, actorId = null, url = '/notifications', sms = false, critical = false }) {
  const [[user]] = await connection.query('SELECT preferred_language, phone, is_phone_verified, routine_sms FROM users WHERE user_id = ?', [userId]);
  if (!user) return;
  const locale = language(user.preferred_language);
  await connection.query(`INSERT INTO notifications (user_id, type, message, event_key, chit_id, actor_id, action_url, payload, language, critical)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE notification_id = notification_id`,
  [userId, type, render(type, payload, locale), key, chitId, actorId, url, JSON.stringify(payload), locale, critical]);
  if (sms) {
    const status = !user.is_phone_verified ? 'SKIPPED' : !critical && !user.routine_sms ? 'SKIPPED' : 'QUEUED';
    await connection.query(`INSERT IGNORE INTO notification_deliveries (notification_id, status, failure_code, contact_hash)
      SELECT notification_id, ?, ?, ? FROM notifications WHERE user_id = ? AND event_key = ?`,
    [status, !user.is_phone_verified ? 'PHONE_NOT_VERIFIED' : status === 'SKIPPED' ? 'PREFERENCE' : null, hash(user.phone || ''), userId, key]);
  }
}
async function groupNotify(connection, { chit, type, key, payload, actorId = null, sms = false, system = false }) {
  const [members] = await connection.query(`SELECT member_id FROM chit_members WHERE chit_id = ? AND status IN (${JOINED_STATUSES.map(() => '?').join(',')})`, [chit.chit_id, ...JOINED_STATUSES]);
  const recipients = new Set([chit.admin_id, ...members.map(m => m.member_id)]);
  for (const userId of recipients) await notify(connection, { userId, type, key, payload, chitId: chit.chit_id, actorId, url: `/chits/${chit.chit_id}?tab=chat`, sms });
  if (system) {
    await connection.query('INSERT IGNORE INTO chat_rooms (chit_id, name) VALUES (?, ?)', [chit.chit_id, chit.group_name.slice(0, 120)]);
    await connection.query("INSERT IGNORE INTO chat_messages (chit_id, kind, body, event_key) VALUES (?, 'SYSTEM', ?, ?)", [chit.chit_id, render(type, payload), key]);
  }
}

// Runs on the same connection as the business audit; transaction callers commit all records together.
async function fromAudit(connection, audit, auditId) {
  const { userId, actionType, referenceType, referenceId, details: d = {} } = audit;
  const supported = ['PAYMENT_RECEIVED','FIXED_PAYOUT_RELEASED','WINNER_PAID','WALLET_DEPOSIT','CHIT_ACTIVATED','CHIT_COMPLETED','CF2_REVIEWED_AND_CLOSED','AUCTION_STARTED','AUCTION_CLOSED','SETTLEMENT_ACCOUNT_UPDATED','GROUP_COMMISSION_CONFIGURED','GROUP_COMMISSION_COLLECTED','COMMISSION_DEDUCTED','DIVIDEND_DISTRIBUTED'];
  if (!supported.includes(actionType)) return;
  let chitId = referenceType === 'CHIT' ? referenceId : d.chit_id;
  if (!chitId && referenceType === 'AUCTION') {
    const [[auction]] = await connection.query('SELECT chit_id FROM auctions WHERE auction_id = ?', [referenceId]);
    chitId = auction?.chit_id;
  }
  const [[chit]] = chitId ? await connection.query('SELECT * FROM chits WHERE chit_id = ?', [chitId]) : [[null]];
  const key = `audit:${auditId}`;
  const payload = { group: chit?.group_name || 'Wallet', month: d.installment_number, amount: d.amount_paid ?? d.amount ?? d.distribution_per_member, reference: d.payout_id || referenceId || auditId };
  if (['CHIT_ACTIVATED','CHIT_COMPLETED','CF2_REVIEWED_AND_CLOSED','AUCTION_STARTED','AUCTION_CLOSED','GROUP_COMMISSION_CONFIGURED'].includes(actionType)) {
    const statuses={CHIT_ACTIVATED:'Group activated',CHIT_COMPLETED:'All scheduled payouts completed',CF2_REVIEWED_AND_CLOSED:'Group settlement completed',AUCTION_STARTED:'Auction started',AUCTION_CLOSED:'Auction completed',GROUP_COMMISSION_CONFIGURED:'Organizer commission configured'};
    if (chit) await groupNotify(connection, { chit, type: 'GROUP_UPDATE', key, payload: { ...payload, status: statuses[actionType] }, actorId: userId, system: true });
  } else if (actionType === 'PAYMENT_RECEIVED') {
    // Settlement totals may include dues already withheld from a payout.
    payload.amount = d.wallet_debit ?? d.amount_paid;
    for (const id of new Set([userId, chit.admin_id])) await notify(connection, { userId: id, type: 'PAYMENT', key, payload, chitId, actorId: userId, url: '/wallet', sms: true, critical: true });
  } else if (actionType === 'DIVIDEND_DISTRIBUTED') {
    const [recipients]=await connection.query("SELECT w.user_id,t.amount FROM transactions t JOIN wallets w USING(wallet_id) WHERE t.reference_type='AUCTION' AND t.reference_id=? AND t.type='DIVIDEND'",[referenceId]);
    for(const recipient of recipients) await notify(connection,{userId:recipient.user_id,type:'PAYOUT',key,payload:{...payload,amount:recipient.amount},chitId,actorId:userId,url:'/wallet',sms:true,critical:true});
  } else if (actionType === 'SETTLEMENT_ACCOUNT_UPDATED') {
    await notify(connection, { userId, type: 'SECURITY_ALERT', key, payload: { detail: 'Payout account details changed' }, sms: true, critical: true, url: '/security' });
  } else {
    if(!Number(payload.amount)) return;
    const recipient = actionType === 'FIXED_PAYOUT_RELEASED' ? d.member_id : userId;
    await notify(connection, { userId: recipient, type: actionType === 'WALLET_DEPOSIT' ? 'WALLET' : 'PAYOUT', key, payload, chitId, actorId: userId, url: '/wallet', sms: true, critical: true });
  }
}
module.exports = { render, notify, groupNotify, fromAudit, templates };
