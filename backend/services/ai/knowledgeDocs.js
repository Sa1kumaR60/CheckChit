const KNOWLEDGE_DOCS = [
  {
    docId: 'doc_login_security',
    intent: 'login_security',
    routes: ['/forgot-password', '/reset-password', '/security', '/'],
    keywords: ['login', 'signin', 'password', 'forgot', 'reset', 'session', 'logout', 'locked', 'security', 'device'],
    phrases: ['cannot login', 'cant login', 'forgot password', 'reset password', 'sign out', 'account security'],
    answers: {
      en:
        'If you are having trouble signing in or need to update your password:\n' +
        '1. Use "Forgot Password" (/forgot-password) on the login page to request a reset.\n' +
        '2. Once signed in, open Account Security (/security) to change your password or sign out of all active devices.\n' +
        '3. Make sure you use the exact email or phone number you registered with.',
      te:
        'లాగిన్ లేదా పాస్‌వర్డ్ సమస్యల కోసం:\n' +
        '1. లాగిన్ పేజీలోని "Forgot Password" (/forgot-password) ద్వారా పాస్‌వర్డ్ రీసెట్ చేయండి.\n' +
        '2. లాగిన్ అయిన తర్వాత Account Security (/security) లో పాస్‌వర్డ్ మార్చవచ్చు లేదా అన్ని పరికరాల నుండి లాగ్ అవుట్ చేయవచ్చు.',
      hi:
        'लॉगिन या पासवर्ड की समस्या के लिए:\n' +
        '1. लॉगिन पेज पर "Forgot Password" (/forgot-password) से पासवर्ड रीसेट करें।\n' +
        '2. साइन इन के बाद Account Security (/security) में पासवर्ड बदलें या सभी डिवाइस से साइन आउट करें।',
    },
    actions: [
      { label: 'Forgot Password', path: '/forgot-password' },
      { label: 'Account Security', path: '/security' },
    ],
  },
  {
    docId: 'doc_kyc_verification',
    intent: 'kyc',
    routes: ['/profile', '/kyc/callback', '/kyc/simulator'],
    keywords: ['kyc', 'verify', 'verification', 'digilocker', 'aadhaar', 'aadhar', 'pan', 'identity', 'pending', 'rejected', 'document'],
    phrases: ['kyc pending', 'kyc status', 'complete kyc', 'verify kyc', 'digilocker kyc'],
    answers: {
      en:
        'To complete or check your KYC verification:\n' +
        '1. Open your Profile (/profile) and start the DigiLocker verification flow (Aadhaar and PAN are verified via DigiLocker).\n' +
        '2. Your verification status (Pending, Verified, or Rejected) is shown on your Profile.\n' +
        '3. Verified KYC is required before participating in live auction bidding.',
      te:
        'మీ KYC ధృవీకరణ పూర్తి చేయడానికి లేదా స్థితి చూడటానికి:\n' +
        '1. మీ Profile (/profile) తెరిచి DigiLocker ద్వారా ఆధార్ మరియు పాన్ ధృవీకరణ ప్రారంభించండి.\n' +
        '2. మీ KYC స్థితి (Pending, Verified, లేదా Rejected) Profile లో కనిపిస్తుంది.\n' +
        '3. లైవ్ వేలంలో బిడ్ చేయడానికి KYC ధృవీకరణ అవసరం.',
      hi:
        'अपना KYC सत्यापन पूरा करने या स्थिति देखने के लिए:\n' +
        '1. अपना Profile (/profile) खोलें और DigiLocker के माध्यम से आधार व पैन सत्यापन पूरा करें।\n' +
        '2. आपकी KYC स्थिति (Pending, Verified, या Rejected) Profile पर दिखती है।\n' +
        '3. लाइव नीलामी में बोली लगाने के लिए सत्यापित KYC आवश्यक है।',
    },
    actions: [{ label: 'Go to Profile & KYC', path: '/profile' }],
  },
  {
    docId: 'doc_invite_members',
    intent: 'invite_members',
    routes: ['/admin', '/chits'],
    keywords: ['invite', 'invitation', 'member', 'members', 'slot', 'token', 'resend', 'add'],
    phrases: ['invite members', 'how to invite', 'send invitation', 'add member', 'my chit group', 'slot token'],
    answers: {
      en:
        'To invite members to your chit group (Chit Operator Admin):\n' +
        '1. Open the Admin Dashboard (/admin) and select your chit group (or open its Chit Details page).\n' +
        '2. Use the Invite Member / Slot Allocation section to enter the member\'s details and send an invitation.\n' +
        '3. Invitations remain valid for 7 days; you can track Pending/Accepted/Expired status or resend from Invitation History.',
      te:
        'మీ చిట్ గ్రూప్‌కు సభ్యులను ఆహ్వానించడానికి (నిర్వాహకుడు):\n' +
        '1. Admin Dashboard (/admin) తెరిచి మీ చిట్ గ్రూప్‌ను ఎంచుకోండి.\n' +
        '2. Invite Member / Slot Allocation ద్వారా సభ్యుని వివరాలు నమోదు చేసి ఆహ్వానం పంపండి.\n' +
        '3. ఆహ్వానాలు 7 రోజుల పాటు చెల్లుబాటు అవుతాయి; Invitation History లో స్థితి చూడవచ్చు.',
      hi:
        'अपने चिट समूह में सदस्यों को आमंत्रित करने के लिए (आयोजक):\n' +
        '1. Admin Dashboard (/admin) खोलें और अपना चिट समूह चुनें।\n' +
        '2. Invite Member / Slot Allocation में सदस्य का विवरण दर्ज कर निमंत्रण भेजें।\n' +
        '3. निमंत्रण 7 दिनों तक वैध रहते हैं; Invitation History से स्थिति देखें या फिर भेजें।',
    },
    actions: [
      { label: 'Admin Dashboard', path: '/admin' },
      { label: 'Create Chit', path: '/create-chit' },
    ],
  },
  {
    docId: 'doc_join_chit',
    intent: 'join_chit',
    routes: ['/member', '/chits'],
    keywords: ['join', 'chit', 'invitation', 'accept', 'decline', 'group', 'member', 'claim'],
    phrases: ['join chit', 'accept invitation', 'pending invitation', 'claim invite'],
    answers: {
      en:
        'To join a chit group as a member:\n' +
        '1. Ask your Chit Operator Admin to send you an invitation or slot token.\n' +
        '2. Open your Member Dashboard (/member) to view Pending Invitations.\n' +
        '3. Click "Accept & Join" within 7 days before the invitation expires.',
      te:
        'సభ్యునిగా చిట్ గ్రూప్‌లో చేరడానికి:\n' +
        '1. మీ చిట్ నిర్వాహకుని నుండి ఆహ్వానం లేదా స్లాట్ టోకెన్ పొందండి.\n' +
        '2. Member Dashboard (/member) లో Pending Invitations చూడండి.\n' +
        '3. 7 రోజులలోపు "Accept & Join" క్లిక్ చేసి చేరండి.',
      hi:
        'सदस्य के रूप में चिट समूह से जुड़ने के लिए:\n' +
        '1. अपने चिट आयोजक से निमंत्रण या स्लॉट टोकन प्राप्त करें।\n' +
        '2. Member Dashboard (/member) पर Pending Invitations देखें।\n' +
        '3. 7 दिनों के भीतर "Accept & Join" पर क्लिक करें।',
    },
    actions: [{ label: 'Member Dashboard', path: '/member' }],
  },
  {
    docId: 'doc_delete_chit',
    intent: 'delete_chit',
    routes: ['/admin', '/chits'],
    keywords: ['delete', 'remove', 'cancel', 'chit', 'group', 'waiting_config', 'draft'],
    phrases: ['delete chit', 'delete the chit', 'delete group', 'remove chit', 'remove group', 'how to delete chit', 'how to delete the chit group'],
    answers: {
      en:
        'How to delete a chit group (Chit Operator Admin):\n' +
        '1. Open your Admin Dashboard (/admin) and click the chit group you want to delete to open its Chit Details page.\n' +
        '2. Click the "Delete Chit" button and confirm.\n' +
        '3. Important rule: Groups that already have joined members, group chat messages, payments, or auction activity are retained for member & financial records and cannot be deleted—only unused/empty groups (e.g., DRAFT or WAITING_CONFIG with no joined members or history) can be deleted.',
      te:
        'చిట్ గ్రూప్‌ను తొలగించడానికి (నిర్వాహకుడు):\n' +
        '1. Admin Dashboard (/admin) తెరిచి, తొలగించాల్సిన గ్రూప్‌పై క్లిక్ చేసి Chit Details పేజీని తెరవండి.\n' +
        '2. "Delete Chit" బటన్‌పై క్లిక్ చేసి నిర్ధారించండి.\n' +
        '3. గమనిక: ఇప్పటికే సభ్యులు చేరిన లేదా చెల్లింపులు/చాట్ చరిత్ర ఉన్న గ్రూపులను రికార్డుల కోసం తొలగించలేము; ఖాళీ గ్రూపులను మాత్రమే తొలగించవచ్చు.',
      hi:
        'चिट समूह को हटाने के लिए (आयोजक):\n' +
        '1. Admin Dashboard (/admin) खोलें और उस समूह पर क्लिक करके Chit Details पेज खोलें।\n' +
        '2. "Delete Chit" बटन दबाकर पुष्टि करें।\n' +
        '3. ध्यान दें: जिन समूहों में सदस्य जुड़ चुके हैं या भुगतान/चैट रिकॉर्ड मौजूद हैं, उन्हें ऑडिट रिकॉर्ड के लिए हटाया नहीं जा सकता; केवल खाली समूह ही हटाए जा सकते हैं।',
    },
    actions: [{ label: 'Admin Dashboard', path: '/admin' }],
  },
  {
    docId: 'doc_profile_photo',
    intent: 'profile_photo',
    routes: ['/profile'],
    keywords: ['photo', 'picture', 'avatar', 'crop', 'zoom', 'upload', 'edit'],
    phrases: ['profile picture', 'profile photo', 'edit profile picture', 'change profile photo', 'upload photo', 'remove photo', 'delete photo'],
    answers: {
      en:
        'How to upload, edit, or remove your profile picture:\n' +
        '1. Open your Profile page (/profile).\n' +
        '2. In the profile photo section at the top, choose a JPEG, PNG, or WebP image (up to 10 MB).\n' +
        '3. Use the photo editor ("Adjust your profile photo") to zoom and position your picture inside the circle preview, then save.\n' +
        '4. You can also remove your existing profile photo from the same photo controls on /profile.',
      te:
        'మీ ప్రొఫైల్ ఫోటోను అప్‌లోడ్ లేదా మార్చడానికి:\n' +
        '1. Profile (/profile) పేజీని తెరవండి.\n' +
        '2. పైన ఉన్న ప్రొఫైల్ ఫోటో విభాగంలో JPEG, PNG, లేదా WebP చిత్రాన్ని ఎంచుకోండి (10 MB వరకు).\n' +
        '3. ఫోటో ఎడిటర్‌లో జూమ్ మరియు పొజిషన్ సెట్ చేసి సేవ్ చేయండి (అక్కడే ఫోటోను తొలగించవచ్చు).',
      hi:
        'अपनी प्रोफ़ाइल फ़ोटो अपलोड, संपादित या हटाने के लिए:\n' +
        '1. Profile (/profile) पेज खोलें।\n' +
        '2. सबसे ऊपर प्रोफ़ाइल फ़ोटो सेक्शन में JPEG, PNG, या WebP छवि (10 MB तक) चुनें।\n' +
        '3. फ़ोटो एडिटर में ज़ूम और पोज़िशन सेट करके सेव करें (आप वहीं से फ़ोटो हटा भी सकते हैं)।',
    },
    actions: [{ label: 'Go to Profile', path: '/profile' }],
  },
  {
    docId: 'doc_edit_profile',
    intent: 'edit_profile',
    routes: ['/profile'],
    keywords: ['profile', 'personal', 'information', 'name', 'email', 'phone', 'edit', 'update', 'sessions', 'devices'],
    phrases: ['edit profile', 'update profile', 'personal information', 'change name', 'change phone', 'active sessions', 'device sessions'],
    answers: {
      en:
        'How to update your profile details and device sessions:\n' +
        '1. Open your Profile page (/profile).\n' +
        '2. Under Personal Information, edit your details and click "Save Changes".\n' +
        '3. On the same page, you can manage Notification Channel Preferences and view or sign out Active Device Sessions.',
      te:
        'మీ ప్రొఫైల్ వివరాలను మార్చడానికి:\n' +
        '1. Profile (/profile) తెరిచి Personal Information లో వివరాలను సవరించి "Save Changes" క్లిక్ చేయండి.\n' +
        '2. అదే పేజీలో నోటిఫికేషన్ ఎంపికలు మరియు యాక్టివ్ డివైస్ సెషన్‌లను నిర్వహించవచ్చు.',
      hi:
        'अपनी प्रोफ़ाइल जानकारी अपडेट करने के लिए:\n' +
        '1. Profile (/profile) खोलकर Personal Information में विवरण बदलें और "Save Changes" दबाएँ।\n' +
        '2. उसी पेज पर आप सूचना विकल्प और सक्रिय डिवाइस सत्र भी प्रबंधित कर सकते हैं।',
    },
    actions: [{ label: 'Go to Profile', path: '/profile' }],
  },
  {
    docId: 'doc_admin_settings',
    intent: 'admin_settings',
    routes: ['/profile', '/monthly-reports'],
    keywords: ['settlement', 'bank', 'defaults', 'default', 'monthly', 'reports', 'report', 'admin'],
    phrases: ['settlement account', 'bank account', 'chit defaults', 'global defaults', 'monthly reports'],
    answers: {
      en:
        'Admin Settings & Reports:\n' +
        '1. Chit Settlement Bank Account & Global Chit Defaults: Open Profile (/profile) as an Admin to configure your settlement bank details and default chit settings.\n' +
        '2. Monthly Reports: Open Monthly Reports (/monthly-reports) to view monthly pool collections, payouts, and performance across your chit groups.',
      te:
        'నిర్వాహకుల సెట్టింగ్‌లు & నివేదికలు:\n' +
        '1. Admin గా Profile (/profile) లో Chit Settlement Bank Account మరియు Global Chit Defaults సెట్ చేయవచ్చు.\n' +
        '2. Monthly Reports (/monthly-reports) లో నెలవారీ పూల్ నివేదికలు చూడవచ్చు.',
      hi:
        'आयोजक सेटिंग्स और रिपोर्ट:\n' +
        '1. Admin के रूप में Profile (/profile) पर Chit Settlement Bank Account और Global Chit Defaults सेट करें।\n' +
        '2. Monthly Reports (/monthly-reports) पर मासिक संग्रह और रिपोर्ट देखें।',
    },
    actions: [
      { label: 'Go to Profile', path: '/profile' },
      { label: 'Monthly Reports', path: '/monthly-reports' },
    ],
  },
  {
    docId: 'doc_delete_account',
    intent: 'delete_account',
    routes: ['/profile', '/security'],
    keywords: ['delete', 'deactivate', 'deactivation', 'close', 'account', 'leave', 'terminate'],
    phrases: ['delete account', 'delete my account', 'delete this account', 'deactivate account', 'deactivate my account', 'close account', 'how to delete account'],
    answers: {
      en:
        'How to deactivate/close your Checkchit account:\n' +
        '1. Open your Profile page (/profile) and scroll to the Account Management section.\n' +
        '2. Optionally enter a reason and click "Deactivate My Account" to confirm.\n' +
        '3. Important rule: Checkchit deactivates accounts (and revokes all login sessions) while preserving financial audit records. You cannot deactivate an account while participating in or managing active chit groups (Waiting Members, Ready to Start, Active, Auction Running, or Payment Collection).',
      te:
        'మీ Checkchit ఖాతాను డీయాక్టివేట్ (తొలగించ) చేయడానికి:\n' +
        '1. Profile (/profile) పేజీని తెరిచి Account Management విభాగానికి వెళ్లండి.\n' +
        '2. కారణం నమోదు చేసి "Deactivate My Account" పై క్లిక్ చేయండి.\n' +
        '3. గమనిక: యాక్టివ్ చిట్ గ్రూపులలో కొనసాగుతున్నప్పుడు లేదా నిర్వహిస్తున్నప్పుడు ఖాతాను డీయాక్టివేట్ చేయలేరు.',
      hi:
        'अपना Checkchit खाता निष्क्रिय (Deactivate) करने के लिए:\n' +
        '1. Profile (/profile) पेज खोलें और Account Management सेक्शन में जाएँ।\n' +
        '2. कारण लिखकर "Deactivate My Account" पर क्लिक करें।\n' +
        '3. ध्यान दें: सक्रिय चिट समूहों में भाग लेते समय या उनका संचालन करते समय खाता निष्क्रिय नहीं किया जा सकता।',
    },
    actions: [{ label: 'Go to Profile', path: '/profile' }],
  },
  {
    docId: 'doc_group_status',
    intent: 'group_status',
    routes: ['/admin', '/member', '/chits'],
    keywords: ['chit', 'group', 'status', 'active', 'many', 'manage', 'currently', 'running', 'my', 'groups', 'list'],
    phrases: ['how many chit', 'currently running', 'chits am i running', 'groups do i manage', 'my chit groups', 'active chit'],
    answers: {
      en:
        'You can view all your chit groups, their current status (such as Waiting Config, Active, Auction Running, or Completed), and member counts directly on your Dashboard (/admin for Operators, /member for Members).',
      te:
        'మీరు నిర్వహిస్తున్న లేదా చేరిన అన్ని చిట్ గ్రూపులు, వాటి ప్రస్తుత స్థితి మరియు సభ్యుల వివరాలను మీ డ్యాష్‌బోర్డ్ (/admin లేదా /member) లో చూడవచ్చు.',
      hi:
        'आप अपने सभी चिट समूह, उनकी वर्तमान स्थिति और सदस्यों की संख्या सीधे अपने डैशबोर्ड (/admin या /member) पर देख सकते हैं।',
    },
    actions: [
      { label: 'Admin Dashboard', path: '/admin' },
      { label: 'Member Dashboard', path: '/member' },
    ],
  },
  {
    docId: 'doc_create_chit',
    intent: 'create_chit',
    routes: ['/create-chit', '/admin', '/monthly-reports'],
    keywords: ['create', 'chit', 'wizard', 'fixed', 'commission', 'admin', 'report', 'rules', 'cf1', 'cf2'],
    phrases: ['create chit', 'new chit', 'monthly report', 'start group', 'admin commission'],
    answers: {
      en:
        'How to create and activate a new chit group (Admin):\n' +
        '1. Open Create Chit (/create-chit) and enter the group name, chit type (Fixed or Auction), format (CF1/CF2), chit value, total members, duration, due date, grace period, late fee rate, and admin commission.\n' +
        '2. Complete the monthly rules / payout schedule and allocate member slots (until this is done, the group stays in WAITING_CONFIG).\n' +
        '3. Activate the group once ready, then send invitations to members from Admin Dashboard (/admin) or the group\'s Chit Details page.\n' +
        '4. Track monthly collections and financial summaries anytime in Monthly Reports (/monthly-reports).',
      te:
        'చిట్ నిర్వాహకులు కొత్త గ్రూప్ సృష్టించడానికి:\n' +
        '1. Create Chit (/create-chit) లో చిట్ విలువ, సభ్యుల సంఖ్య, నెలవారీ వాయిదా, గడువు తేదీ, ఆలస్య రుసుము మరియు కమిషన్ సెట్ చేయండి.\n' +
        '2. Admin Dashboard (/admin) నుండి సభ్యులను ఆహ్వానించి, Monthly Reports (/monthly-reports) లో నివేదికలు చూడండి.',
      hi:
        'चिट आयोजक नया समूह बनाने के लिए:\n' +
        '1. Create Chit (/create-chit) में चिट मूल्य, सदस्य संख्या, मासिक किस्त, देय तिथि, विलंब शुल्क और कमीशन सेट करें।\n' +
        '2. Admin Dashboard (/admin) से सदस्यों को आमंत्रित करें और Monthly Reports (/monthly-reports) देखें।',
    },
    actions: [
      { label: 'Create Chit', path: '/create-chit' },
      { label: 'Admin Dashboard', path: '/admin' },
    ],
  },
  {
    docId: 'doc_payments_installments',
    intent: 'payments',
    routes: ['/payments'],
    keywords: ['payment', 'pay', 'installment', 'due', 'late', 'fee', 'fine', 'penalty', 'grace', 'merit', 'overdue', 'unpaid', 'paid'],
    phrases: ['monthly installment', 'late fee', 'due date', 'payment pending', 'merit score', 'grace period'],
    answers: {
      en:
        'Managing monthly installments on Checkchit:\n' +
        '1. Open Payments (/payments) to view your installment schedule, due dates, late fees, and authoritative recorded payment status (Paid On Time, Paid Early, Late Payment, or Unpaid).\n' +
        '2. Under Checkchit\'s operator-collected workflow, members transfer installments directly to their chit operator via UPI/bank transfer and the operator verifies & records it (wallet installment payment is also supported in /payments where wallet balance is available).\n' +
        '3. If you already transferred money to your operator and the status still shows Unpaid, please ask your operator to verify and record the payment—a chat message alone cannot mark an installment as paid.',
      te:
        'నెలవారీ వాయిదాల వివరాలు మరియు స్థితి:\n' +
        '1. Payments (/payments) పేజీలో మీ వాయిదాల షెడ్యూల్, గడువు తేదీలు, ఆలస్య రుసుము మరియు అధికారిక చెల్లింపు స్థితి (Paid/Unpaid) చూడవచ్చు.\n' +
        '2. మీరు నేరుగా మీ చిట్ నిర్వాహకునికి UPI/బ్యాంక్ ద్వారా చెల్లించి, ఇంకా Unpaid అని చూపిస్తుంటే నిర్వాహకుడు దానిని ధృవీకరించి నమోదు చేయాల్సి ఉంటుంది.',
      hi:
        'मासिक किस्तों और भुगतान की स्थिति:\n' +
        '1. Payments (/payments) पेज पर आप अपनी किस्त का शेड्यूल, देय तिथि, विलंब शुल्क और आधिकारिक भुगतान स्थिति (Paid/Unpaid) देख सकते हैं।\n' +
        '2. यदि आपने अपने चिट आयोजक को सीधे UPI/बैंक से भुगतान किया है और स्थिति अभी भी Unpaid दिख रही है, तो आयोजक द्वारा सत्यापन और रिकॉर्ड करने के बाद ही यह अपडेट होगी।',
    },
    actions: [{ label: 'Go to Payments', path: '/payments' }],
  },
  {
    docId: 'doc_auctions',
    intent: 'auctions',
    routes: ['/auctions'],
    keywords: ['auction', 'bid', 'bidding', 'discount', 'winner', 'dividend', 'payout', 'liquidity', 'pool'],
    phrases: ['live auction', 'discount bidding', 'place bid', 'auction winner', 'cash flow safe'],
    answers: {
      en:
        'How monthly auctions work and close on Checkchit:\n' +
        '1. Starting an auction (Admin): Once the monthly collection threshold is met, the Chit Operator Admin starts the month\'s auction from the Admin Dashboard or Auctions (/auctions).\n' +
        '2. Bidding (Members): Members with verified KYC place discount bids; the highest valid discount bid leads within cash-flow-safe liquidity rules.\n' +
        '3. Closing & Payout (Admin): The Admin closes/calculates the auction result—the winner receives the prize payout (total pool minus discount, commission, and reserve) and the discount is distributed as dividends among eligible members.\n' +
        '4. Settlement: Approved prize payouts, organizer commissions, and residual dividends are tracked as direct obligations on the group page and disbursed via Cash, UPI, or Bank Transfer with receipts and member acknowledgement (no wallet credits required).',
      te:
        'నెలవారీ వేలం (Auction) విధానం:\n' +
        '1. మీ గ్రూప్ వేలం ప్రారంభమైనప్పుడు Auctions (/auctions) తెరవండి (బిడ్ చేయడానికి KYC ధృవీకరణ అవసరం).\n' +
        '2. సభ్యులు డిస్కౌంట్ బిడ్లు వేస్తారు; చెల్లుబాటు అయ్యే అత్యధిక డిస్కౌంట్ బిడ్ విజేతగా నిలుస్తుంది.\n' +
        '3. నిర్వాహకుడు వేలం ముగించిన తర్వాత చెల్లింపు నేరుగా నగదు, UPI లేదా బ్యాంక్ బదిలీ ద్వారా విడుదల చేయబడుతుంది.',
      hi:
        'मासिक नीलामी (Auction) कैसे काम करती है:\n' +
        '1. समूह की नीलामी खुलने पर Auctions (/auctions) खोलें (बोली लगाने के लिए सत्यापित KYC आवश्यक है)।\n' +
        '2. सदस्य डिस्काउंट बोली लगाते हैं; नियमों के अनुसार सबसे अधिक वैध डिस्काउंट बोली विजेता बनती है।\n' +
        '3. आयोजक द्वारा नीलामी बंद करने के बाद पुरस्कार राशि सीधे नकद, UPI या बैंक ट्रांसफर से दी जाती है।',
    },
    actions: [{ label: 'Go to Auctions', path: '/auctions' }],
  },
  {
    docId: 'doc_chats_notifications',
    intent: 'chats_notifications',
    routes: ['/chats', '/notifications'],
    keywords: ['chat', 'chats', 'message', 'announcement', 'notification', 'notifications', 'alert', 'sms', 'mute', 'pin'],
    phrases: ['group chat', 'organizer announcement', 'sms reminder', 'mute conversation'],
    answers: {
      en:
        'Staying updated with your chit group:\n' +
        '1. Group Chats (/chats) lets you message your group and read pinned Organizer Announcements.\n' +
        '2. Notifications (/notifications) lists payment reminders, auction alerts, and system updates.',
      te:
        'మీ గ్రూప్ సమాచారం కోసం:\n' +
        '1. Group Chats (/chats) లో సందేశాలు పంపవచ్చు మరియు నిర్వాహకుని ప్రకటనలు చూడవచ్చు.\n' +
        '2. Notifications (/notifications) లో వాయిదా గుర్తుచూపులు మరియు వేలం అలర్ట్‌లు వస్తాయి.',
      hi:
        'अपने समूह से जुड़े रहने के लिए:\n' +
        '1. Group Chats (/chats) में समूह के संदेश और आयोजक की घोषणाएँ देखें।\n' +
        '2. Notifications (/notifications) में भुगतान अनुस्मारक और नीलामी अलर्ट दिखते हैं।',
    },
    actions: [
      { label: 'Group Chats', path: '/chats' },
      { label: 'Notifications', path: '/notifications' },
    ],
  },
  {
    docId: 'doc_language_support',
    intent: 'language_support',
    routes: ['/support'],
    keywords: ['language', 'telugu', 'hindi', 'english', 'translate', 'support', 'help', 'contact', 'ticket', 'issue', 'email'],
    phrases: ['change language', 'contact support', 'support ticket', 'talk to human'],
    answers: {
      en:
        'Changing language or contacting Support:\n' +
        '1. Use the "Change language" selector in the top bar to switch between English, తెలుగు (Telugu), and हिन्दी (Hindi).\n' +
        '2. Visit Support (/support) to ask Checkchit AI or send an issue report with your transaction/group reference.',
      te:
        'భాష మార్చడానికి లేదా సహాయం పొందడానికి:\n' +
        '1. పై మెనూలోని "Change language" ద్వారా English, తెలుగు, లేదా हिन्दी ఎంచుకోండి.\n' +
        '2. సహాయం కోసం Support (/support) పేజీని సందర్శించండి.',
      hi:
        'भाषा बदलने या सहायता पाने के लिए:\n' +
        '1. ऊपर दिए गए "Change language" से English, తెలుగు, या हिन्दी चुनें।\n' +
        '2. सहायता के लिए Support (/support) पेज पर जाएँ।',
    },
    actions: [{ label: 'Open Support', path: '/support' }],
  },
];

// Canonicalize plurals, voice typos, and Telugu/Hindi/Tenglish/Hinglish terms to English KB tokens
const SYNONYM_MAP = {
  // Plurals & common speech-to-text variants
  chits: 'chit',
  cheat: 'chit',
  cheats: 'chit',
  sheet: 'chit',
  sheets: 'chit',
  pic: 'picture',
  pics: 'picture',
  dp: 'picture',
  image: 'picture',
  photos: 'photo',
  pictures: 'picture',
  change: 'edit',
  update: 'edit',
  modify: 'edit',
  remove: 'delete',
  groups: 'group',
  members: 'member',
  installments: 'installment',
  payments: 'payment',
  auctions: 'auction',
  invitations: 'invitation',
  dues: 'due',
  running: 'active',
  managing: 'manage',
  // Telugu & Tenglish
  katte: 'payment',
  kattu: 'payment',
  kattali: 'pay',
  dabbu: 'money',
  dabbuly: 'money',
  paata: 'auction',
  pata: 'auction',
  velam: 'auction',
  entha: 'fee',
  inka: 'pending',
  undi: 'pending',
  naa: 'my',
  ela: 'how',
  cheyali: 'how',
  chudali: 'view',
  baki: 'due',
  bakaya: 'due',
  aalasyam: 'late',
  rusumu: 'fee',
  // Hindi & Hinglish
  mera: 'my',
  meri: 'my',
  kist: 'installment',
  paisa: 'money',
  paise: 'money',
  kyu: 'why',
  kyun: 'why',
  dikha: 'pending',
  raha: 'pending',
  kaise: 'how',
  kare: 'how',
  karna: 'how',
  boli: 'auction',
  nilami: 'auction',
  neelami: 'auction',
  bhugtan: 'payment',
  bakiya: 'due',
  jurmana: 'penalty',
  // Telugu script keywords
  'వాయిదా': 'installment',
  'చెల్లింపు': 'payment',
  'వేలం': 'auction',
  'సహాయం': 'support',
  'పాస్‌వర్డ్': 'password',
  'లాగిన్': 'login',
  'ఆహ్వానం': 'invitation',
  // Hindi script keywords
  'किस्त': 'installment',
  'भुगतान': 'payment',
  'नीलामी': 'auction',
  'सहायता': 'support',
  'पासवर्ड': 'password',
  'लॉगिन': 'login',
  'निमंत्रण': 'invitation',
};

const ESCALATION_PHRASES = [
  'still not working',
  'not resolved',
  'did not help',
  'talk to human',
  'human support',
  'create ticket',
  'support ticket',
  'raise ticket',
  'agent please',
];

module.exports = {
  KNOWLEDGE_DOCS,
  SYNONYM_MAP,
  ESCALATION_PHRASES,
};
