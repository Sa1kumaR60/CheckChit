import { useCallback, useEffect, useState } from 'react';
import { LanguageContext } from './languageContext';
import api from './api/client';
import { getToken } from './utils/authStorage';

const words = {
  'Notifications': ['నోటిఫికేషన్లు','सूचनाएँ'], 'Group chats': ['గ్రూప్ చాట్‌లు','समूह चैट'], 'Support': ['సహాయం','सहायता'],
  'Change language': ['భాష మార్చండి','भाषा बदलें'], 'Dashboard':['డ్యాష్‌బోర్డ్','डैशबोर्ड'], 'Wallet':['వాలెట్','वॉलेट'],
  'Chat & Updates':['చాట్ & సమాచారం','चैट और अपडेट'], 'Group details':['గ్రూప్ వివరాలు','समूह विवरण'],
  'Send':['పంపండి','भेजें'], 'Sending…':['పంపుతోంది…','भेज रहे हैं…'], 'Reply':['ప్రత్యుత్తరం','जवाब दें'],
  'Edit':['మార్చండి','संपादित करें'], 'Delete':['తొలగించండి','हटाएँ'], 'Cancel':['రద్దు','रद्द करें'], 'Save':['భద్రపరచండి','सहेजें'],
  'Message deleted':['సందేశం తొలగించబడింది','संदेश हटा दिया गया'], 'Edited':['మార్చబడింది','संपादित'],
  'Official update':['అధికారిక సమాచారం','आधिकारिक अपडेट'], 'Organizer announcement':['నిర్వాహకుని ప్రకటన','आयोजक की घोषणा'],
  'Announcement':['ప్రకటన','घोषणा'], 'Ask members to acknowledge':['సభ్యుల నుండి చదివిన నిర్ధారణ కోరండి','सदस्यों से पढ़ने की पुष्टि माँगें'],
  'I’ve read this':['నేను చదివాను','मैंने पढ़ लिया'], 'Acknowledged':['చదివినట్లు నిర్ధారించారు','पढ़ने की पुष्टि की'],
  'Acknowledgements':['చదివిన నిర్ధారణలు','पढ़ने की पुष्टियाँ'], 'Pin':['పిన్ చేయండి','पिन करें'], 'Unpin':['పిన్ తీసేయండి','पिन हटाएँ'],
  'Mute conversation':['చాట్ నోటిఫికేషన్లు ఆపండి','चैट सूचनाएँ बंद करें'], 'Unmute conversation':['చాట్ నోటిఫికేషన్లు ప్రారంభించండి','चैट सूचनाएँ चालू करें'],
  'Load older messages':['పాత సందేశాలు చూపండి','पुराने संदेश दिखाएँ'], 'Write a message…':['సందేశం రాయండి…','संदेश लिखें…'],
  'Send an SMS alert':['SMS సమాచారం పంపండి','SMS सूचना भेजें'], 'Preview recipients':['గ్రహీతలను చూడండి','प्राप्तकर्ता देखें'],
  'Confirm and send':['నిర్ధారించి పంపండి','पुष्टि करके भेजें'], 'Members':['సభ్యులు','सदस्य'], 'Restrict posting':['సందేశాలు పంపడం పరిమితం చేయండి','संदेश भेजना प्रतिबंधित करें'],
  'Restore posting':['పంపే అనుమతి పునరుద్ధరించండి','संदेश भेजने की अनुमति बहाल करें'], 'Reason':['కారణం','कारण'], 'Restriction ends':['పరిమితి ముగింపు','प्रतिबंध समाप्ति'],
  'This conversation is read-only.':['ఈ సంభాషణ చదవడానికి మాత్రమే.','यह बातचीत केवल पढ़ने के लिए है।'],
  'Posting is temporarily restricted. Reading and payments remain available.':['సందేశాలు పంపడం తాత్కాలికంగా పరిమితం చేయబడింది. చదవడం, చెల్లింపులు అందుబాటులో ఉన్నాయి.','संदेश भेजना अस्थायी रूप से प्रतिबंधित है। पढ़ना और भुगतान उपलब्ध हैं।'],
  'No messages yet. Start the conversation.':['ఇంకా సందేశాలు లేవు. సంభాషణ ప్రారంభించండి.','अभी कोई संदेश नहीं है। बातचीत शुरू करें।'],
  'Reading this announcement does not accept changes to financial terms.':['ఈ ప్రకటన చదవడం ఆర్థిక నిబంధనల మార్పులకు అంగీకారం కాదు.','यह घोषणा पढ़ना वित्तीय शर्तों में बदलाव की स्वीकृति नहीं है।'],
  'Inbox':['ఇన్‌బాక్స్','इनबॉक्स'], 'Sent history':['పంపిన చరిత్ర','भेजे गए संदेश'], 'Mark as read':['చదివినట్లు గుర్తించండి','पढ़ा हुआ चिह्नित करें'],
  'Open':['తెరవండి','खोलें'], 'All':['అన్నీ','सभी'], 'Unread':['చదవనివి','अपठित'], 'Load more':['మరిన్ని చూపండి','और दिखाएँ'],
  'No notifications.':['నోటిఫికేషన్లు లేవు.','कोई सूचना नहीं है।'], 'SMS status':['SMS స్థితి','SMS स्थिति'],
  'Routine SMS reminders':['సాధారణ SMS గుర్తుచూపులు','नियमित SMS अनुस्मारक'], 'Security and transaction notices remain enabled.':['భద్రతా, లావాదేవీ సమాచారం కొనసాగుతుంది.','सुरक्षा और लेनदेन सूचनाएँ जारी रहेंगी।'],
  'SMS delivery is not connected yet.':['SMS పంపే సేవ ఇంకా అనుసంధానించబడలేదు.','SMS सेवा अभी जुड़ी नहीं है।'],
  'Your phone must be verified before SMS can be delivered.':['SMS అందుకోవడానికి మీ ఫోన్ ధృవీకరించాలి.','SMS पाने के लिए आपका फ़ोन सत्यापित होना चाहिए।'],
  'Email us':['మాకు ఇమెయిల్ పంపండి','हमें ईमेल करें'], 'Copy email':['ఇమెయిల్ కాపీ చేయండి','ईमेल कॉपी करें'],
  'Subject':['విషయం','विषय'], 'Transaction or group reference (optional)':['లావాదేవీ లేదా గ్రూప్ సూచన (ఐచ్ఛికం)','लेनदेन या समूह संदर्भ (वैकल्पिक)'],
  'Describe your issue':['మీ సమస్య వివరించండి','अपनी समस्या बताएँ'], 'Open email app':['ఇమెయిల్ యాప్ తెరవండి','ईमेल ऐप खोलें'],
  'Send the email from your email app to contact support.':['సహాయం కోసం మీ ఇమెయిల్ యాప్ నుండి ఇమెయిల్ పంపండి.','सहायता के लिए अपने ईमेल ऐप से ईमेल भेजें।'],
  'Never include passwords, OTPs or full bank details.':['పాస్‌వర్డ్‌లు, OTPలు, పూర్తి బ్యాంకు వివరాలు పంపవద్దు.','पासवर्ड, OTP या पूरा बैंक विवरण साझा न करें।'],
  'Account security':['ఖాతా భద్రత','खाता सुरक्षा'], 'Confirm your password':['మీ పాస్‌వర్డ్ నిర్ధారించండి','अपना पासवर्ड पुष्टि करें'],
  'Password':['పాస్‌వర్డ్','पासवर्ड'], 'Confirm':['నిర్ధారించండి','पुष्टि करें'], 'Sign out all sessions':['అన్ని సెషన్‌ల నుండి నిష్క్రమించండి','सभी सत्रों से साइन आउट करें'],
  'Reset password':['పాస్‌వర్డ్ మార్చండి','पासवर्ड रीसेट करें'], 'This wasn’t me':['ఇది నేను చేయలేదు','यह मैंने नहीं किया'],
  'Available balance':['అందుబాటులో ఉన్న నిల్వ','उपलब्ध शेष राशि'], 'Transfers in progress':['ప్రాసెసింగ్‌లో ఉన్న బదిలీలు','प्रक्रिया में ट्रांसफर'],
  'Transfer to UPI':['UPIకి బదిలీ','UPI पर ट्रांसफर'], 'UPI ID':['UPI ID','UPI ID'], 'Amount':['మొత్తం','राशि'], 'Fee':['రుసుము','शुल्क'],
  'Total wallet debit':['వాలెట్ నుండి మొత్తం తగ్గింపు','वॉलेट से कुल कटौती'], 'Recipient receives':['గ్రహీతకు అందే మొత్తం','प्राप्तकर्ता को मिलने वाली राशि'],
  'Recipient':['గ్రహీత','प्राप्तकर्ता'], 'Review transfer':['బదిలీ సమీక్షించండి','ट्रांसफर की समीक्षा करें'],
  'I accept the fee shown above.':['పైన చూపిన రుసుమును అంగీకరిస్తున్నాను.','मैं ऊपर दिखाए गए शुल्क को स्वीकार करता हूँ।'],
  'Confirm transfer':['బదిలీ నిర్ధారించండి','ट्रांसफर की पुष्टि करें'], 'Transfer history':['బదిలీ చరిత్ర','ट्रांसफर इतिहास'],
  'Bank and UPI transfers are not available yet.':['బ్యాంక్ మరియు UPI బదిలీలు ఇంకా అందుబాటులో లేవు.','बैंक और UPI ट्रांसफर अभी उपलब्ध नहीं हैं।'],
  'Online wallet funding is not available yet.':['ఆన్‌లైన్ వాలెట్ నిధుల జమ ఇంకా అందుబాటులో లేదు.','ऑनलाइन वॉलेट में पैसे जोड़ना अभी उपलब्ध नहीं है।'],
  'Chat name (optional)':['చాట్ పేరు (ఐచ్ఛికం)','चैट का नाम (वैकल्पिक)'], 'Defaults to the chit group name.':['చిట్ గ్రూప్ పేరు వాడబడుతుంది.','चिट समूह का नाम इस्तेमाल होगा।'],
  'Accept & Join':['అంగీకరించి చేరండి','स्वीकार करें और जुड़ें'], 'Decline':['తిరస్కరించండి','अस्वीकार करें'], 'Expires':['గడువు','समाप्ति'],
  'Pending invitations':['పెండింగ్ ఆహ్వానాలు','लंबित निमंत्रण'], 'Cancel invitation':['ఆహ్వానం రద్దు చేయండి','निमंत्रण रद्द करें'],
  'Invitation history':['ఆహ్వానాల చరిత్ర','निमंत्रण इतिहास'], 'Resend invitation':['మళ్లీ ఆహ్వానం పంపండి','निमंत्रण फिर भेजें'],
  'Invitations expire after seven days. Resending creates a new invitation and checks member eligibility again.':['ఆహ్వానాల గడువు ఏడు రోజులు. మళ్లీ పంపేటప్పుడు కొత్త ఆహ్వానం సృష్టించి సభ్యుని అర్హతను తిరిగి పరిశీలిస్తాము.','निमंत्रण सात दिनों में समाप्त होते हैं। फिर भेजने पर नया निमंत्रण बनता है और सदस्य की पात्रता दोबारा जाँची जाती है।'],
  'No invitations yet.':['ఇంకా ఆహ్వానాలు లేవు.','अभी कोई निमंत्रण नहीं है।'], 'Member':['సభ్యుడు','सदस्य'], 'Status':['స్థితి','स्थिति'], 'Action':['చర్య','कार्रवाई'],
  'Phone verification':['ఫోన్ ధృవీకరణ','फ़ोन सत्यापन'], 'Phone verified.':['ఫోన్ ధృవీకరించబడింది.','फ़ोन सत्यापित हो गया।'],
  'Request verification code':['ధృవీకరణ కోడ్ కోరండి','सत्यापन कोड माँगें'], 'Verification code':['ధృవీకరణ కోడ్','सत्यापन कोड'], 'Verify':['ధృవీకరించండి','सत्यापित करें'],
  'Code requested. Check your phone.':['కోడ్ కోరబడింది. మీ ఫోన్ చూడండి.','कोड का अनुरोध किया गया। अपना फ़ोन देखें।'],
  'Add money':['డబ్బు జమ చేయండి','पैसे जोड़ें'], 'Continue to payment':['చెల్లింపుకు కొనసాగండి','भुगतान के लिए आगे बढ़ें'], 'Funding history':['వాలెట్ జమల చరిత్ర','वॉलेट जमा इतिहास'],
  'Check your wallet history for the payment status.':['చెల్లింపు స్థితి కోసం వాలెట్ చరిత్ర చూడండి.','भुगतान की स्थिति के लिए वॉलेट इतिहास देखें।'],
  'Unable to start payment.':['చెల్లింపు ప్రారంభించలేకపోయాము.','भुगतान शुरू नहीं हो सका।'],
  'Queued':['పంపేందుకు వేచి ఉంది','भेजने की प्रतीक्षा में'], 'Processing':['ప్రాసెసింగ్‌లో ఉంది','प्रक्रिया में'],
  'Accepted by SMS provider':['SMS సేవ స్వీకరించింది','SMS सेवा ने स्वीकार किया'], 'Delivered':['చేరింది','पहुँच गया'],
  'Delivery failed':['చేరలేదు','नहीं पहुँच पाया'], 'Service not connected':['సేవ అనుసంధానించలేదు','सेवा जुड़ी नहीं है'], 'Not sent':['పంపలేదు','भेजा नहीं गया'],
  'Phone not verified':['ఫోన్ ధృవీకరించలేదు','फ़ोन सत्यापित नहीं है'], 'SMS preference disabled':['SMS ఎంపిక నిలిపివేయబడింది','SMS विकल्प बंद है'],
  'Delivery outcome unknown':['SMS చేరిన స్థితి తెలియదు','SMS पहुँचने की स्थिति अज्ञात है'], 'Provider rejected delivery':['SMS సేవ తిరస్కరించింది','SMS सेवा ने अस्वीकार किया'],
  'Installment already paid':['వాయిదా ఇప్పటికే చెల్లించబడింది','किस्त पहले ही भुगतान हो गई'], 'Invitation resolved':['ఆహ్వానంపై చర్య పూర్తయింది','निमंत्रण पर कार्रवाई पूरी हुई'],
  'PENDING':['పెండింగ్','लंबित'], 'ACCEPTED':['అంగీకరించారు','स्वीकृत'], 'REJECTED':['తిరస్కరించారు','अस्वीकृत'], 'CANCELLED':['రద్దు','रद्द'], 'EXPIRED':['గడువు ముగిసింది','समाप्त'],
  'QUEUED':['క్యూలో ఉంది','कतार में'], 'PROCESSING':['ప్రాసెసింగ్‌లో ఉంది','प्रक्रिया में'], 'COMPLETED':['పూర్తయింది','पूर्ण'], 'FAILED':['విఫలమైంది','विफल'], 'REVERSED':['తిరిగి జమ అయింది','वापस जमा हुआ'], 'REVIEW':['స్థితి నిర్ధారణలో ఉంది','स्थिति की जाँच चल रही है'],
  'Loading conversation…':['సంభాషణ లోడ్ అవుతోంది…','बातचीत लोड हो रही है…'], 'Unable to load conversation.':['సంభాషణ లోడ్ కాలేదు.','बातचीत लोड नहीं हो सकी।'],
  'SMS contains a link to this update. Delivery requires a connected SMS service and a verified phone.':['SMSలో ఈ సమాచారానికి లింక్ ఉంటుంది. SMS సేవ అనుసంధానం, ధృవీకరించిన ఫోన్ అవసరం.','SMS में इस अपडेट का लिंक होगा। जुड़ी SMS सेवा और सत्यापित फ़ोन आवश्यक हैं।'],
  'Review unexpected activity, sign out other devices and reset your password. If you cannot access your account, contact support.':['అనుమానాస్పద చర్యలను పరిశీలించి, ఇతర పరికరాల నుండి నిష్క్రమించి, పాస్‌వర్డ్ మార్చండి. ఖాతాను తెరవలేకపోతే సహాయాన్ని సంప్రదించండి.','अप्रत्याशित गतिविधि जाँचें, दूसरे उपकरणों से साइन आउट करें और पासवर्ड बदलें। खाते में प्रवेश न हो तो सहायता लें।'],
  'Security alert':['భద్రతా సమాచారం','सुरक्षा सूचना'], 'Group update':['గ్రూప్ సమాచారం','समूह अपडेट'], 'Invitation':['ఆహ్వానం','निमंत्रण'], 'Payment':['చెల్లింపు','भुगतान'], 'Payout':['చెల్లింపు జమ','राशि जमा'], 'Payment reminder':['చెల్లింపు గుర్తుచూపు','भुगतान अनुस्मारक'], 'Identity verification':['గుర్తింపు ధృవీకరణ','पहचान सत्यापन'], 'Wallet funding':['వాలెట్ జమ','वॉलेट जमा'], 'Transfer':['బదిలీ','ट्रांसफर'],
  'My Wallet & Finance':['నా వాలెట్ మరియు ఆర్థిక వివరాలు','मेरा वॉलेट और वित्त'], 'Add funds, view transaction history, and manage dues from your wallet.':['వాలెట్‌లో డబ్బు జమ చేసి, లావాదేవీల చరిత్ర చూసి, బకాయిలు చెల్లించండి.','वॉलेट में पैसे जोड़ें, लेनदेन इतिहास देखें और बकाया भुगतान करें।'],
  'All monthly installments are securely processed directly from this wallet.':['అన్ని నెలవారీ వాయిదాలు ఈ వాలెట్ నుండి చెల్లించబడతాయి.','सभी मासिक किस्तों का भुगतान इस वॉलेट से किया जाता है।'],
  'Transaction History':['లావాదేవీల చరిత్ర','लेनदेन इतिहास'], 'No transactions logged in this wallet yet.':['ఈ వాలెట్‌లో ఇంకా లావాదేవీలు లేవు.','इस वॉलेट में अभी कोई लेनदेन नहीं है।'],
  'Tx ID':['లావాదేవీ ID','लेनदेन ID'], 'Type':['రకం','प्रकार'], 'Description':['వివరణ','विवरण'], 'Timestamp':['తేదీ మరియు సమయం','दिनांक और समय'],
  'Login':['లాగిన్','लॉगिन'], 'Sign In':['లాగిన్ చేయండి','साइन इन करें'], 'Register':['నమోదు','पंजीकरण'], 'Logout':['నిష్క్రమించండి','लॉग आउट'], 'Phone Number':['ఫోన్ నంబర్','फ़ोन नंबर'], 'Email':['ఇమెయిల్','ईमेल'], 'Full Name':['పూర్తి పేరు','पूरा नाम'],
  'My Profile':['నా ప్రొఫైల్','मेरा प्रोफ़ाइल'], 'My Wallet':['నా వాలెట్','मेरा वॉलेट'], 'Chit Groups':['చిట్ గ్రూపులు','चिट समूह'], 'Create Chit':['చిట్ సృష్టించండి','चिट बनाएँ'], 'Create Chit Group':['చిట్ గ్రూప్ సృష్టించండి','चिट समूह बनाएँ'], 'View Chits':['చిట్ గ్రూపులు చూడండి','चिट समूह देखें'],
  'Member Dashboard':['సభ్యుని డ్యాష్‌బోర్డ్','सदस्य डैशबोर्ड'], 'Admin Dashboard':['నిర్వాహకుని డ్యాష్‌బోర్డ్','आयोजक डैशबोर्ड'], 'Recent Notifications':['ఇటీవలి నోటిఫికేషన్లు','हाल की सूचनाएँ'], 'Pending Invitations':['పెండింగ్ ఆహ్వానాలు','लंबित निमंत्रण'],
  'Installment':['వాయిదా','किस्त'], 'Amount Paid':['చెల్లించిన మొత్తం','भुगतान की राशि'], 'Month':['నెల','महीना'], 'Winner Name':['విజేత పేరు','विजेता का नाम'], 'Organizer':['నిర్వాహకుడు','आयोजक'], 'Total Value':['మొత్తం విలువ','कुल मूल्य'], 'Name':['పేరు','नाम'],
  'Payment History':['చెల్లింపుల చరిత్ర','भुगतान इतिहास'], 'Make Payment':['చెల్లించండి','भुगतान करें'], 'Pay Installment':['వాయిదా చెల్లించండి','किस्त का भुगतान करें'], 'Installment Payments Ledger':['వాయిదా చెల్లింపుల రికార్డు','किस्त भुगतान रिकॉर्ड'],
  'Personal Information':['వ్యక్తిగత సమాచారం','व्यक्तिगत जानकारी'], 'Notification Preferences':['నోటిఫికేషన్ ఎంపికలు','सूचना विकल्प'], 'Security & Sessions':['భద్రత మరియు సెషన్లు','सुरक्षा और सत्र'], 'Account Management':['ఖాతా నిర్వహణ','खाता प्रबंधन'], 'Save Changes':['మార్పులు భద్రపరచండి','बदलाव सहेजें'],
};
export function LanguageProvider({ children }) {
  const [locale, setLocale] = useState(() => ['en','te','hi'].includes(localStorage.getItem('chit_language')) ? localStorage.getItem('chit_language') : 'en');
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  useEffect(() => {
    const load = () => { if (getToken()) api.get('/notifications/preferences').then(r => { if(['en','te','hi'].includes(r.data.language)){setLocale(r.data.language);localStorage.setItem('chit_language',r.data.language);} }).catch(() => {}); };
    load(); window.addEventListener('auth-changed',load);
    return () => window.removeEventListener('auth-changed',load);
  }, []);
  const changeLanguage = async value => {
    if (getToken()) await api.put('/notifications/preferences', { language:value });
    localStorage.setItem('chit_language',value); setLocale(value);
  };
  const t = useCallback(text => locale === 'en' ? text : words[text]?.[locale === 'te' ? 0 : 1] || text, [locale]);
  return <LanguageContext.Provider value={{ locale, changeLanguage, t }}>{children}</LanguageContext.Provider>;
}
