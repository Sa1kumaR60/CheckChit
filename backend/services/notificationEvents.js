const { JOINED_STATUSES, language, hash } = require('./communicationPolicy');

const templates = {
  AUCTION_STARTED: ['Bidding has started for {group}. Open the auction to participate.', '{group} వేలం ప్రారంభమైంది. పాల్గొనడానికి వేలం తెరవండి.', '{group} की नीलामी शुरू हो गई है। भाग लेने के लिए नीलामी खोलें।'],
  AUCTION_OUTBID: ['Another bid has overtaken yours in {group}. Open the auction for the latest bid.', '{group}లో మీ బిడ్‌ను మరొక బిడ్ అధిగమించింది. తాజా బిడ్ కోసం వేలం తెరవండి.', '{group} में आपकी बोली से अधिक बोली लगी है। नवीनतम बोली के लिए नीलामी खोलें।'],
  AUCTION_RESULT: ['The auction result for {group} is ready. Open the auction for details; payout is a separate step.', '{group} వేలం ఫలితం సిద్ధంగా ఉంది. వివరాలకు వేలం తెరవండి; చెల్లింపు వేరే దశ.', '{group} का नीलामी परिणाम तैयार है। विवरण के लिए नीलामी खोलें; भुगतान अलग चरण है।'],
  CHAT_MESSAGE: ['A new message is available in {group}. Open the conversation to read it.', '{group}లో కొత్త సందేశం ఉంది. చదవడానికి సంభాషణ తెరవండి.', '{group} में नया संदेश है। पढ़ने के लिए बातचीत खोलें।'],
  INVITATION: ['You have an invitation to {group}. Review the terms and accept or decline within seven days.', '{group}లో చేరేందుకు ఆహ్వానం వచ్చింది. నిబంధనలు చూసి ఏడు రోజుల్లో అంగీకరించండి లేదా తిరస్కరించండి.', '{group} में शामिल होने का निमंत्रण मिला है। शर्तें देखकर सात दिनों में स्वीकार या अस्वीकार करें।'],
  INVITATION_ACCEPTED: ['Membership confirmed for {group}.', '{group}లో సభ్యత్వం నిర్ధారించబడింది.', '{group} में सदस्यता की पुष्टि हो गई है।'],
  INVITATION_REJECTED: ['An invitation to {group} was declined.', '{group} ఆహ్వానం తిరస్కరించబడింది.', '{group} का निमंत्रण अस्वीकार किया गया।'],
  INVITATION_EXPIRED: ['An invitation to {group} has expired.', '{group} ఆహ్వానం గడువు ముగిసింది.', '{group} का निमंत्रण समाप्त हो गया।'],
  INVITATION_CANCELLED: ['An invitation to {group} was cancelled.', '{group} ఆహ్వానం రద్దు చేయబడింది.', '{group} का निमंत्रण रद्द किया गया।'],
  PAYMENT: ['Installment {month} for {group}: ₹{amount} paid from the member wallet. Reference {reference}.', '{group}, వాయిదా {month}: వాలెట్ నుండి ₹{amount} చెల్లించబడింది. సూచన {reference}.', '{group}, किस्त {month}: वॉलेट से ₹{amount} का भुगतान हुआ। संदर्भ {reference}।'],
  DIRECT_PAYMENT_SUBMITTED: ['{group}, installment {month}: ₹{amount} UPI claim submitted with reference {reference}. Please verify and confirm.', '{group}, వాయిదా {month}: ₹{amount} యూపీఐ చెల్లింపు (సూచన {reference}) ధృవీకరణకు పంపబడింది. దయచేసి పరిశీలించి నిర్ధారించండి.', '{group}, किस्त {month}: ₹{amount} का यूपीआई दावा (संदर्भ {reference}) जमा किया गया है। कृपया सत्यापित कर पुष्टि करें।'],
  DIRECT_PAYMENT_CONFIRMED: ['{group}, installment {month}: ₹{amount} ({method}) payment confirmed. Receipt {reference}.', '{group}, వాయిదా {month}: ₹{amount} ({method}) చెల్లింపు నిర్ధారించబడింది. రసీదు {reference}.', '{group}, किस्त {month}: ₹{amount} ({method}) का भुगतान पुष्ट हो गया है। रसीद {reference}।'],
  DIRECT_PAYMENT_REJECTED: ['{group}, installment {month}: ₹{amount} UPI claim (reference {reference}) was rejected. Reason: {reason}.', '{group}, వాయిదా {month}: ₹{amount} యూపీఐ దావా (సూచన {reference}) తిరస్కరించబడింది. కారణం: {reason}.', '{group}, किस्त {month}: ₹{amount} का यूपीआई दावा (संदर्भ {reference}) अस्वीकार कर दिया गया। कारण: {reason}।'],
  DIRECT_PAYMENT_REVERSED: ['{group}, installment {month}: confirmed payment of ₹{amount} (receipt {reference}) was reversed. Reason: {reason}.', '{group}, వాయిదా {month}: ₹{amount} (రసీదు {reference}) నిర్ధారించిన చెల్లింపు రద్దు చేయబడింది. కారణం: {reason}.', '{group}, किस्त {month}: ₹{amount} (रसीद {reference}) का पुष्ट भुगतान उलट दिया गया। कारण: {reason}।'],
  DIVIDEND_CREDITED: ['{group}, auction month {month}: ₹{amount} dividend applied directly to reduce your future installment dues.', '{group}, వేలం నెల {month}: ₹{amount} డివిడెండ్ మీ భవిష్యత్ వాయిదా బకాయిని తగ్గించడానికి జమ చేయబడింది.', '{group}, नीलामी माह {month}: ₹{amount} लाभांश सीधे आपकी आगामी किस्तों को कम करने के लिए लागू किया गया।'],
  DIVIDEND_RESIDUAL_CREATED: ['{group}, auction month {month}: ₹{applied} applied to future installments and ₹{residual} scheduled as a direct residual payout.', '{group}, వేలం నెల {month}: ₹{applied} భవిష్యత్ వాయిదాలకు వర్తింపబడింది మరియు ₹{residual} నేరుగా చెల్లించాల్సిన మిగులు డివిడెండ్‌గా నమోదైంది.', '{group}, नीलामी माह {month}: ₹{applied} आगामी किस्तों में समायोजित हुआ और ₹{residual} प्रत्यक्ष शेष लाभांश भुगतान के रूप में दर्ज हुआ।'],
  PAYOUT_METHOD_CHANGE_PROPOSED: ['{group}: organizer proposed switching your payout of ₹{amount} to {method}. Reason: {reason}. Review and confirm in the app.', '{group}: మీ ₹{amount} చెల్లింపును {method} కు మార్చాలని నిర్వాహకుడు ప్రతిపాదించారు. కారణం: {reason}. యాప్‌లో నిర్ధారించండి.', '{group}: आयोजक ने आपका ₹{amount} भुगतान {method} में बदलने का प्रस्ताव दिया है। कारण: {reason}। ऐप में समीक्षा कर पुष्टि करें।'],
  PAYOUT_METHOD_CHANGE_APPROVED: ['{group}: member approved switching payout of ₹{amount} to {method}. Ref {reference}.', '{group}: ₹{amount} చెల్లింపును {method} కు మార్చడానికి సభ్యుడు అంగీకరించారు. సూచన {reference}.', '{group}: सदस्य ने ₹{amount} भुगतान को {method} में बदलने की मंजूरी दे दी है। संदर्भ {reference}।'],
  PAYOUT_METHOD_CHANGE_REJECTED: ['{group}: member declined switching payout to {method}. Original payout obligation stays reserved.', '{group}: {method} కు చెల్లింపు మార్పును సభ్యుడు తిరస్కరించారు. అసలు చెల్లింపు బాధ్యత అలాగే ఉంటుంది.', '{group}: सदस्य ने {method} भुगतान बदलाव प्रस्ताव अस्वीकार कर दिया। मूल भुगतान दायित्व सुरक्षित है।'],
  PAYOUT_METHOD_CHANGE_WITHDRAWN: ['{group}: member withdrew consent for payout method change ({method}). Reason: {reason}.', '{group}: చెల్లింపు పద్ధతి మార్పు ({method}) సమ్మతిని సభ్యుడు ఉపసంహరించారు. కారణం: {reason}.', '{group}: सदस्य ने भुगतान माध्यम बदलने ({method}) की सहमति वापस ले ली है। कारण: {reason}।'],
  PAYOUT_METHOD_CHANGE_CANCELLED: ['{group}: organizer cancelled pending payout method change proposal ({method}).', '{group}: పెండింగ్‌లో ఉన్న చెల్లింపు పద్ధతి మార్పు ప్రతిపాదన ({method}) రద్దు చేయబడింది.', '{group}: लंबित भुगतान माध्यम परिवर्तन प्रस्ताव ({method}) रद्द कर दिया गया।'],
  PAYOUT_DISBURSEMENT_RECORDED: ['{group}: ₹{amount} ({method}) residual payout recorded (Ref {reference}). Status: {status}.', '{group}: ₹{amount} ({method}) మిగులు చెల్లింపు నమోదైంది (సూచన {reference}). స్థితి: {status}.', '{group}: ₹{amount} ({method}) शेष लाभांश भुगतान दर्ज किया गया (संदर्भ {reference})। स्थिति: {status}।'],
  PAYOUT_DISBURSEMENT_DEBITED: ['{group}: ₹{amount} ({method}) transfer debited from group bank account (Ref {reference}); awaiting confirmation.', '{group}: ₹{amount} ({method}) బదిలీ గ్రూప్ బ్యాంక్ ఖాతా నుండి డెబిట్ అయింది (సూచన {reference}); నిర్ధారణ పెండింగ్.', '{group}: ₹{amount} ({method}) अंतरण समूह बैंक खाते से डेबिट हुआ (संदर्भ {reference}); पुष्टि शेष है।'],
  PAYOUT_DISBURSEMENT_CONFIRMED: ['{group}: ₹{amount} ({method}) payout confirmed. Receipt {reference}.', '{group}: ₹{amount} ({method}) చెల్లింపు నిర్ధారించబడింది. రసీదు {reference}.', '{group}: ₹{amount} ({method}) भुगतान पुष्ट हो गया। रसीद {reference}।'],
  PAYOUT_CASH_ACKNOWLEDGED: ['{group}: member acknowledged ₹{amount} physical cash payout. Receipt {reference}.', '{group}: ₹{amount} నగదు చెల్లింపును సభ్యుడు నిర్ధారించారు. రసీదు {reference}.', '{group}: सदस्य ने ₹{amount} नकद भुगतान की रसीद स्वीकार की। रसीद {reference}।'],
  PAYOUT_CASH_ACK_REMINDER: ['{group}: please acknowledge receipt of ₹{amount} physical cash payout in the app.', '{group}: ₹{amount} నగదు చెల్లింపు అందినట్లు యాప్‌లో నిర్ధారించండి.', '{group}: कृपया ऐप में ₹{amount} नकद भुगतान प्राप्त होने की पुष्टि करें।'],
  PAYOUT_DISBURSEMENT_DISPUTED: ['{group}: member raised a dispute on ₹{amount} ({method}) payout. Reason: {reason}.', '{group}: ₹{amount} ({method}) చెల్లింపుపై సభ్యుడు వివాదం లేవనెత్తారు. కారణం: {reason}.', '{group}: सदस्य ने ₹{amount} ({method}) भुगतान पर विवाद दर्ज किया है। कारण: {reason}।'],
  PAYOUT_DISBURSEMENT_FAILED_AFTER_DEBIT: ['{group}: ₹{amount} ({method}) payout failed after bank debit (Ref {reference}). Reason: {reason}. Obligation reopened.', '{group}: ₹{amount} ({method}) చెల్లింపు బ్యాంక్ డెబిట్ తర్వాత విఫలమైంది (సూచన {reference}). కారణం: {reason}.', '{group}: ₹{amount} ({method}) भुगतान बैंक डेबिट के बाद विफल रहा (संदर्भ {reference})। कारण: {reason}। दायित्व पुनः खुला।'],
  PAYOUT_DISBURSEMENT_REVERSED: ['{group}: ₹{amount} ({method}) payout reversed (Ref {reference}). Reason: {reason}. Obligation reopened.', '{group}: ₹{amount} ({method}) చెల్లింపు రద్దు చేయబడింది (సూచన {reference}). కారణం: {reason}.', '{group}: ₹{amount} ({method}) भुगतान उलट दिया गया (संदर्भ {reference})। कारण: {reason}। दायित्व पुनः खुला।'],
  PAYOUT_DISBURSEMENT_CANCELLED: ['{group}: pending ₹{amount} ({method}) payout was cancelled before bank debit (Ref {reference}).', '{group}: బ్యాంక్ డెబిట్‌కు ముందే ₹{amount} ({method}) చెల్లింపు రద్దు చేయబడింది (సూచన {reference}).', '{group}: बैंक डेबिट से पहले ₹{amount} ({method}) भुगतान रद्द किया गया (संदर्भ {reference})।'],
  PAYOUT_RECOVERY_RECORDED: ['{group}: recovery claim of ₹{amount} ({method}) submitted for verification.', '{group}: ₹{amount} ({method}) రికవరీ దావా ధృవీకరణకు పంపబడింది.', '{group}: ₹{amount} ({method}) वसूली दावा सत्यापन के लिए दर्ज किया गया।'],
  PAYOUT_RECOVERY_VERIFIED: ['{group}: ₹{amount} ({method}) payout recovery verified; group balance restored.', '{group}: ₹{amount} ({method}) రికవరీ నిర్ధారించబడింది; గ్రూప్ బ్యాలెన్స్ పునరుద్ధరించబడింది.', '{group}: ₹{amount} ({method}) वसूली सत्यापित हुई; समूह शेष बहाल हुआ।'],
  PAYOUT_RECOVERY_REJECTED: ['{group}: ₹{amount} recovery claim was rejected. Reason: {reason}.', '{group}: ₹{amount} రికవరీ దావా తిరస్కరించబడింది. కారణం: {reason}.', '{group}: ₹{amount} वसूली दावा अस्वीकार किया गया। कारण: {reason}।'],
  PAYOUT_OBLIGATION_CREATED: ['{group}: ₹{amount} direct payout obligation recorded (no wallet credit). Organizer will disburse via Cash, UPI, or Bank Transfer.', '{group}: ₹{amount} నేరుగా చెల్లింపు బాధ్యత నమోదైంది. నిర్వాహకులు నగదు, UPI లేదా బ్యాంక్ ద్వారా చెల్లిస్తారు.', '{group}: ₹{amount} प्रत्यक्ष भुगतान दायित्व दर्ज हुआ। आयोजक नकद, UPI या बैंक से भुगतान करेंगे।'],
  PAYOUT: ['₹{amount} credited to your wallet for {group}. Reference {reference}.', '{group} కోసం మీ వాలెట్‌కు ₹{amount} జమ అయింది. సూచన {reference}.', '{group} के लिए आपके वॉलेट में ₹{amount} जमा हुए। संदर्भ {reference}।'],
  WALLET: ['Wallet update: ₹{amount} credited. Reference {reference}.', 'వాలెట్ నవీకరణ: ₹{amount} జమ అయింది. సూచన {reference}.', 'वॉलेट अपडेट: ₹{amount} जमा हुए। संदर्भ {reference}।'],
  REMINDER: ['{group}, installment {month}: ₹{amount} outstanding. Due date: {due}.', '{group}, వాయిదా {month}: ₹{amount} బకాయి. గడువు: {due}.', '{group}, किस्त {month}: ₹{amount} बाकी हैं। देय तिथि: {due}।'],
  ANNOUNCEMENT: ['An important update from your organizer is available in {group}. Open the app to read it.', '{group}లో నిర్వాహకుని ముఖ్యమైన సమాచారం ఉంది. చదవడానికి యాప్ తెరవండి.', '{group} में आपके आयोजक का महत्वपूर्ण अपडेट है। पढ़ने के लिए ऐप खोलें।'],
  GROUP_UPDATE: ['{group}: {status}. Open the group for details.', '{group}: {status}. వివరాలకు గ్రూప్ తెరవండి.', '{group}: {status}। विवरण के लिए समूह खोलें।'],
  SECURITY_ALERT: ['Security alert: {detail}. If this was not you, secure your account or contact support.', 'భద్రతా హెచ్చరిక: {detail}. ఇది మీరు చేయకపోతే ఖాతాను సురక్షితం చేయండి లేదా సహాయాన్ని సంప్రదించండి.', 'सुरक्षा सूचना: {detail}। यदि यह आपने नहीं किया, तो खाता सुरक्षित करें या सहायता लें।'],
  TRANSFER: ['Transfer {reference}: {status}. Amount ₹{amount}; fee ₹{fee}. Open your wallet for details.', 'బదిలీ {reference}: {status}. మొత్తం ₹{amount}; రుసుము ₹{fee}. వివరాలకు వాలెట్ తెరవండి.', 'ट्रांसफर {reference}: {status}। राशि ₹{amount}; शुल्क ₹{fee}। विवरण के लिए वॉलेट खोलें।'],
  FUNDING: ['Wallet funding {reference}: {status}. Amount ₹{amount}.', 'వాలెట్ జమ {reference}: {status}. మొత్తం ₹{amount}.', 'वॉलेट जमा {reference}: {status}। राशि ₹{amount}।'],
  KYC_STATUS: ['Identity verification: {status}. Open your profile for details.', 'గుర్తింపు ధృవీకరణ: {status}. వివరాలకు మీ ప్రొఫైల్ తెరవండి.', 'पहचान सत्यापन: {status}। विवरण के लिए अपना प्रोफ़ाइल खोलें।'],
  POSITION_INTERCHANGE_REQUESTED: ['{group}: {member} requested to exchange payout position #{posA} with your position #{posB}. Review and respond within 72 hours.', '{group}: {member} చెల్లింపు స్థానం #{posA} ను మీ స్థానం #{posB} తో మార్చుకోవాలని అభ్యర్థించారు. 72 గంటల్లో స్పందించండి.', '{group}: {member} ने भुगतान स्थान #{posA} को आपके स्थान #{posB} से बदलने का अनुरोध किया है। 72 घंटों में जवाब दें।'],
  POSITION_INTERCHANGE_ACCEPTED: ['{group}: both members consented to exchange payout positions #{posA} and #{posB}. Organizer approval required.', '{group}: స్థానాల #{posA}, #{posB} మార్పిడికి ఇద్దరు సభ్యులు అంగీకరించారు. నిర్వాహకుని అనుమతి అవసరం.', '{group}: दोनों सदस्यों ने स्थान #{posA} और #{posB} बदलने की सहमति दी है। आयोजक की मंजूरी आवश्यक है।'],
  POSITION_INTERCHANGE_REJECTED: ['{group}: the position interchange request was declined.', '{group}: స్థాన మార్పిడి అభ్యర్థన తిరస్కరించబడింది.', '{group}: स्थान बदलने का अनुरोध अस्वीकार कर दिया गया।'],
  POSITION_INTERCHANGE_WITHDRAWN: ['{group}: the pending position interchange request was withdrawn.', '{group}: పెండింగ్‌లో ఉన్న స్థాన మార్పిడి అభ్యర్థన ఉపసంహరించబడింది.', '{group}: लंबित स्थान परिवर्तन अनुरोध वापस ले लिया गया।'],
  POSITION_INTERCHANGE_EXPIRED: ['{group}: position interchange request (#{posA} ↔ #{posB}) expired after 72 hours.', '{group}: స్థాన మార్పిడి అభ్యర్థన (#{posA} ↔ #{posB}) 72 గంటల తర్వాత గడువు ముగిసింది.', '{group}: स्थान परिवर्तन अनुरोध (#{posA} ↔ #{posB}) 72 घंटों के बाद समाप्त हो गया।'],
  POSITION_INTERCHANGE_COMPLETED: ['{group}: position interchange approved. Your payout position moved from #{oldPos} to #{newPos}. Financial history remains unchanged.', '{group}: స్థాన మార్పిడి ఆమోదించబడింది. మీ చెల్లింపు స్థానం #{oldPos} నుండి #{newPos} కు మారింది. ఆర్థిక చరిత్ర మారదు.', '{group}: स्थान परिवर्तन स्वीकृत हुआ। आपका भुगतान स्थान #{oldPos} से #{newPos} हो गया है। वित्तीय इतिहास अपरिवर्तित है।'],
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
  await require('./pushNotifications').enqueue(connection, userId, key);
  if (sms) {
    const status = !user.is_phone_verified ? 'SKIPPED' : !critical && !user.routine_sms ? 'SKIPPED' : 'QUEUED';
    await connection.query(`INSERT IGNORE INTO notification_deliveries (notification_id, status, failure_code, contact_hash)
      SELECT notification_id, ?, ?, ? FROM notifications WHERE user_id = ? AND event_key = ?`,
    [status, !user.is_phone_verified ? 'PHONE_NOT_VERIFIED' : status === 'SKIPPED' ? 'PREFERENCE' : null, hash(user.phone || ''), userId, key]);
  }
}
async function groupNotify(connection, { chit, type, key, payload, actorId = null, sms = false, system = false, excludeActor = false, url = null }) {
  const [members] = await connection.query(`SELECT member_id FROM chit_members WHERE chit_id = ? AND status IN (${JOINED_STATUSES.map(() => '?').join(',')})`, [chit.chit_id, ...JOINED_STATUSES]);
  const recipients = new Set([chit.admin_id, ...members.map(m => m.member_id)]);
  for (const userId of recipients) {
    if (excludeActor && Number(userId) === Number(actorId)) continue;
    await notify(connection, { userId, type, key, payload, chitId: chit.chit_id, actorId, url: url || `/chits/${chit.chit_id}?tab=chat`, sms });
  }
  if (system) {
    await connection.query('INSERT IGNORE INTO chat_rooms (chit_id, name) VALUES (?, ?)', [chit.chit_id, (chit.group_name || 'Chit group').slice(0, 120)]);
    await connection.query("INSERT IGNORE INTO chat_messages (chit_id, kind, body, event_key) VALUES (?, 'SYSTEM', ?, ?)", [chit.chit_id, render(type, payload), key]);
  }
}

// Runs on the same connection as the business audit; transaction callers commit all records together.
async function fromAudit(connection, audit, auditId) {
  const { userId, actionType, referenceType, referenceId, details: d = {} } = audit;
  const supported = [
    'PAYMENT_RECEIVED','DIRECT_PAYMENT_SUBMITTED','DIRECT_PAYMENT_CONFIRMED','DIRECT_PAYMENT_REJECTED','DIRECT_PAYMENT_REVERSED',
    'FIXED_PAYOUT_RELEASED','WINNER_PAID','WALLET_DEPOSIT','CHIT_ACTIVATED','CHIT_COMPLETED','CF2_REVIEWED_AND_CLOSED',
    'AUCTION_STARTED','AUCTION_CLOSED','AUCTION_WINNER_DECLARED','SETTLEMENT_ACCOUNT_UPDATED','GROUP_COMMISSION_CONFIGURED',
    'GROUP_COMMISSION_COLLECTED','COMMISSION_DEDUCTED','DIVIDEND_DISTRIBUTED','AUCTION_DIVIDENDS_ALLOCATED',
    'PAYOUT_METHOD_CHANGE_PROPOSED','PAYOUT_METHOD_CHANGE_APPROVED','PAYOUT_METHOD_CHANGE_REJECTED',
    'PAYOUT_METHOD_CHANGE_WITHDRAWN','PAYOUT_METHOD_CHANGE_CANCELLED',
    'PAYOUT_DISBURSEMENT_RECORDED','PAYOUT_DISBURSEMENT_DEBITED','PAYOUT_DISBURSEMENT_CONFIRMED',
    'PAYOUT_CASH_ACKNOWLEDGED','PAYOUT_CASH_ACK_REMINDER','PAYOUT_DISBURSEMENT_DISPUTED',
    'PAYOUT_DISBURSEMENT_FAILED_AFTER_DEBIT','PAYOUT_DISBURSEMENT_REVERSED','PAYOUT_DISBURSEMENT_CANCELLED',
    'PAYOUT_RECOVERY_RECORDED','PAYOUT_RECOVERY_VERIFIED','PAYOUT_RECOVERY_REJECTED',
  ];
  if (!supported.includes(actionType)) return;
  let chitId = referenceType === 'CHIT' ? referenceId : d.chit_id;
  if (!chitId && referenceType === 'AUCTION') {
    const [[auction]] = await connection.query('SELECT chit_id FROM auctions WHERE auction_id = ?', [referenceId]);
    chitId = auction?.chit_id;
  }
  const [[chit]] = chitId ? await connection.query('SELECT * FROM chits WHERE chit_id = ?', [chitId]) : [[null]];
  const key = `audit:${auditId}`;
  const payload = {
    group: chit?.group_name || 'Chit group',
    month: d.installment_number,
    amount: d.amount_paid ?? d.amount ?? d.recovered_amount ?? d.authorized_amount ?? d.distribution_per_member,
    applied: d.applied_amount ?? 0,
    residual: d.residual_obligation_amount ?? 0,
    reference: d.receipt_number || d.utr_reference || d.reference_number || d.consent_evidence_ref || d.organizer_auth_reference || d.payout_id || referenceId || auditId,
    method: d.payment_method || d.requested_alternative_method || d.recovery_method,
    status: d.status,
    reason: d.rejection_reason || d.reversal_reason || d.failure_reason || d.dispute_reason || d.proposal_reason || d.withdrawal_reason || d.reason,
  };
  if (['AUCTION_STARTED','AUCTION_CLOSED','AUCTION_WINNER_DECLARED'].includes(actionType)) {
    if (chit) await groupNotify(connection, { chit, type: actionType === 'AUCTION_STARTED' ? 'AUCTION_STARTED' : 'AUCTION_RESULT', key,
      payload: { group: chit.group_name || 'Chit group', auctionId: referenceId }, actorId: userId, system: true, url: `/auctions?chitId=${chit.chit_id}` });
  } else if (['CHIT_ACTIVATED','CHIT_COMPLETED','CF2_REVIEWED_AND_CLOSED','GROUP_COMMISSION_CONFIGURED'].includes(actionType)) {
    const statuses={CHIT_ACTIVATED:'Group activated',CHIT_COMPLETED:'All scheduled payouts completed',CF2_REVIEWED_AND_CLOSED:'Group settlement completed',AUCTION_STARTED:'Auction started',AUCTION_CLOSED:'Auction completed',GROUP_COMMISSION_CONFIGURED:'Organizer commission configured'};
    if (chit) await groupNotify(connection, { chit, type: 'GROUP_UPDATE', key, payload: { ...payload, status: statuses[actionType] }, actorId: userId, system: true });
  } else if (actionType === 'PAYMENT_RECEIVED') {
    // Settlement totals may include dues already withheld from a payout.
    payload.amount = d.wallet_debit ?? d.amount_paid;
    for (const id of new Set([userId, chit.admin_id])) await notify(connection, { userId: id, type: 'PAYMENT', key, payload, chitId, actorId: userId, url: `/payments?chitId=${chit.chit_id}`, sms: true, critical: true });
  } else if (actionType === 'DIRECT_PAYMENT_SUBMITTED') {
    if (chit) await notify(connection, { userId: chit.admin_id, type: 'DIRECT_PAYMENT_SUBMITTED', key, payload, chitId, actorId: userId, url: `/payments?chitId=${chit.chit_id}`, sms: true, critical: true });
  } else if (actionType === 'DIRECT_PAYMENT_CONFIRMED') {
    if (chit) {
      for (const id of new Set([d.member_id || userId, chit.admin_id])) {
        await notify(connection, { userId: id, type: 'DIRECT_PAYMENT_CONFIRMED', key, payload, chitId, actorId: userId, url: `/payments?chitId=${chit.chit_id}`, sms: true, critical: true });
      }
    }
  } else if (actionType === 'DIRECT_PAYMENT_REJECTED') {
    if (chit && d.member_id) {
      await notify(connection, { userId: d.member_id, type: 'DIRECT_PAYMENT_REJECTED', key, payload, chitId, actorId: userId, url: `/payments?chitId=${chit.chit_id}`, sms: true, critical: true });
    }
  } else if (actionType === 'DIRECT_PAYMENT_REVERSED') {
    if (chit) {
      for (const id of new Set([d.member_id || userId, chit.admin_id])) {
        await notify(connection, { userId: id, type: 'DIRECT_PAYMENT_REVERSED', key, payload, chitId, actorId: userId, url: `/payments?chitId=${chit.chit_id}`, sms: true, critical: true });
      }
    }
  } else if (actionType === 'DIVIDEND_DISTRIBUTED') {
    if (chit && Array.isArray(d.member_outcomes)) {
      for (const outcome of d.member_outcomes) {
        await notify(connection, {
          userId: outcome.member_id,
          type: 'PAYOUT',
          key: `${key}:legacy-div:${outcome.member_id}`,
          payload: { ...payload, amount: outcome.original_amount },
          chitId,
          actorId: userId,
          url: `/payments?chitId=${chit.chit_id}`,
          sms: true,
          critical: true,
        });
      }
    }
  } else if (actionType === 'AUCTION_DIVIDENDS_ALLOCATED') {
    if (chit && Array.isArray(d.member_outcomes)) {
      for (const outcome of d.member_outcomes) {
        const hasResidual = Number(outcome.residual_obligation_amount || 0) > 0;
        const type = hasResidual ? 'DIVIDEND_RESIDUAL_CREATED' : 'DIVIDEND_CREDITED';
        await notify(connection, {
          userId: outcome.member_id,
          type,
          key: `${key}:m:${outcome.member_id}`,
          payload: {
            ...payload,
            amount: outcome.original_amount,
            applied: outcome.applied_amount,
            residual: outcome.residual_obligation_amount,
          },
          chitId,
          actorId: userId,
          url: `/payments?chitId=${chit.chit_id}`,
          sms: true,
          critical: false,
        });
      }
    }
  } else if (['PAYOUT_METHOD_CHANGE_PROPOSED','PAYOUT_METHOD_CHANGE_CANCELLED'].includes(actionType)) {
    if (chit && d.member_id) {
      await notify(connection, {
        userId: d.member_id,
        type: actionType,
        key,
        payload,
        chitId,
        actorId: userId,
        url: `/chits/${chit.chit_id}`,
        sms: true,
        critical: true,
      });
    }
  } else if (['PAYOUT_METHOD_CHANGE_APPROVED','PAYOUT_METHOD_CHANGE_REJECTED','PAYOUT_METHOD_CHANGE_WITHDRAWN'].includes(actionType)) {
    if (chit) {
      await notify(connection, {
        userId: chit.admin_id,
        type: actionType,
        key,
        payload,
        chitId,
        actorId: userId,
        url: `/chits/${chit.chit_id}`,
        sms: true,
        critical: true,
      });
    }
  } else if (['PAYOUT_DISBURSEMENT_RECORDED','PAYOUT_DISBURSEMENT_DEBITED','PAYOUT_DISBURSEMENT_CONFIRMED','PAYOUT_CASH_ACK_REMINDER','PAYOUT_DISBURSEMENT_CANCELLED'].includes(actionType)) {
    if (chit && d.member_id) {
      await notify(connection, {
        userId: d.member_id,
        type: actionType,
        key,
        payload,
        chitId,
        actorId: userId,
        url: `/chits/${chit.chit_id}`,
        sms: true,
        critical: true,
      });
    }
  } else if (['PAYOUT_CASH_ACKNOWLEDGED','PAYOUT_DISBURSEMENT_DISPUTED','PAYOUT_RECOVERY_RECORDED','PAYOUT_RECOVERY_VERIFIED','PAYOUT_RECOVERY_REJECTED'].includes(actionType)) {
    if (chit) {
      await notify(connection, {
        userId: chit.admin_id,
        type: actionType,
        key,
        payload,
        chitId,
        actorId: userId,
        url: `/chits/${chit.chit_id}`,
        sms: true,
        critical: true,
      });
    }
  } else if (['PAYOUT_DISBURSEMENT_FAILED_AFTER_DEBIT','PAYOUT_DISBURSEMENT_REVERSED'].includes(actionType)) {
    if (chit) {
      for (const id of new Set([d.member_id, chit.admin_id].filter(Boolean))) {
        await notify(connection, {
          userId: id,
          type: actionType,
          key,
          payload,
          chitId,
          actorId: userId,
          url: `/chits/${chit.chit_id}`,
          sms: true,
          critical: true,
        });
      }
    }
  } else if (actionType === 'SETTLEMENT_ACCOUNT_UPDATED') {
    await notify(connection, { userId, type: 'SECURITY_ALERT', key, payload: { detail: 'Payout account details changed' }, sms: true, critical: true, url: '/security' });
  } else if (d.settlement_mode === 'DIRECT_PAYOUT' || ['FIXED_PAYOUT_RELEASED', 'AUCTION_PAYOUT_RELEASED', 'CF2_REVIEWED_AND_CLOSED'].includes(actionType) && d.settlement_mode === 'DIRECT_PAYOUT') {
    if (!Number(payload.amount)) return;
    const recipient = ['FIXED_PAYOUT_RELEASED', 'AUCTION_PAYOUT_RELEASED'].includes(actionType) ? (d.member_id || userId) : userId;
    await notify(connection, {
      userId: recipient,
      type: 'PAYOUT_OBLIGATION_CREATED',
      key,
      payload: { ...payload, amount: d.net_payout ?? d.amount ?? payload.amount },
      chitId,
      actorId: userId,
      url: chit ? `/chits/${chit.chit_id}` : '/dashboard',
      sms: true,
      critical: true,
    });
  } else {
    if(!Number(payload.amount)) return;
    const recipient = actionType === 'FIXED_PAYOUT_RELEASED' ? d.member_id : userId;
    await notify(connection, { userId: recipient, type: actionType === 'WALLET_DEPOSIT' ? 'WALLET' : 'PAYOUT', key, payload, chitId, actorId: userId, url: chit ? `/chits/${chit.chit_id}` : '/notifications', sms: true, critical: true });
  }
}
module.exports = { render, notify, groupNotify, fromAudit, templates };
