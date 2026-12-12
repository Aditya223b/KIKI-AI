// Tamil and Telugu copy for the mentor flow, keyed by the English text.
// Tamil and Telugu learners see their language first, then the English. Any string
// missing here falls back to the existing Hindi / English pair, so nothing breaks.
// Please have a native speaker review before wider use.

const T = {
  // Questions 2–5 and the call offer
  'What would you like English to help you do?': ['ஆங்கிலம் உங்களுக்கு எதற்கு உதவ வேண்டும்?', 'ఇంగ్లీష్ మీకు దేనికి సహాయపడాలి అనుకుంటున్నారు?'],
  'Is there a date you’re preparing for?': ['நீங்கள் தயாராகும் ஏதாவது குறிப்பிட்ட தேதி இருக்கிறதா?', 'మీరు సిద్ధమవుతున్న ఏదైనా ప్రత్యేక తేదీ ఉందా?'],
  'When would you like to practise, and for how long?': ['எப்போது, எவ்வளவு நேரம் பயிற்சி செய்ய விரும்புகிறீர்கள்?', 'ఎప్పుడు, ఎంతసేపు ప్రాక్టీస్ చేయాలనుకుంటున్నారు?'],
  'Tell me one line about your day, in any language.': ['உங்கள் நாளைப் பற்றி ஏதாவது ஒரு மொழியில் ஒரு வரி சொல்லுங்கள்.', 'మీ రోజు గురించి ఏ భాషలోనైనా ఒక్క వాక్యం చెప్పండి.'],
  'Shall we start a five-minute call?': ['இப்போது ஐந்து நிமிட அழைப்பைத் தொடங்கலாமா?', 'ఇప్పుడు ఐదు నిమిషాల కాల్ మొదలుపెడదామా?'],
  'Ready for your next call?': ['அடுத்த அழைப்புக்குத் தயாரா?', 'తదుపరి కాల్‌కి సిద్ధమా?'],
  // Goal buttons
  'Job or interview': ['வேலை அல்லது நேர்காணல்', 'ఉద్యోగం లేదా ఇంటర్వ్యూ'],
  'Family, business or confidence': ['குடும்பம், வியாபாரம் அல்லது தன்னம்பிக்கை', 'కుటుంబం, వ్యాపారం లేదా ఆత్మవిశ్వాసం'],
  'Studies or IELTS': ['படிப்பு அல்லது IELTS', 'చదువు లేదా IELTS'],
  'Moving abroad': ['வெளிநாடு செல்வது', 'విదేశాలకు వెళ్లడం'],
  // Onboarding controls and messages
  'Speaking practice': ['பேச்சுப் பயிற்சி', 'మాట్లాడే ప్రాక్టీస్'],
  'Ready to practise': ['பயிற்சிக்குத் தயார்', 'ప్రాక్టీస్‌కి సిద్ధం'],
  '▶ Hear question': ['▶ கேள்வியைக் கேளுங்கள்', '▶ ప్రశ్న వినండి'],
  '■ Stop audio': ['■ நிறுத்து', '■ ఆపండి'],
  'Audio could not play. Tap to retry.': ['ஒலியை இயக்க முடியவில்லை. மீண்டும் தட்டவும்.', 'ఆడియో ప్లే కాలేదు. మళ్లీ ట్యాప్ చేయండి.'],
  'Check your answer or choose one of the options.': ['உங்கள் பதிலைச் சரிபார்க்கவும் அல்லது கீழே ஒரு விருப்பத்தைத் தேர்ந்தெடுக்கவும்.', 'మీ సమాధానం సరిచూడండి లేదా కింద ఒక ఎంపికను ఎంచుకోండి.'],
  'Connection interrupted. Try again.': ['இணைப்பு துண்டிக்கப்பட்டது. மீண்டும் முயற்சிக்கவும்.', 'కనెక్షన్ తెగిపోయింది. మళ్లీ ప్రయత్నించండి.'],
  'Try again, type, or choose an option.': ['மீண்டும் பேசுங்கள், தட்டச்சு செய்யுங்கள், அல்லது ஒரு விருப்பத்தைத் தேர்ந்தெடுங்கள்.', 'మళ్లీ మాట్లాడండి, టైప్ చేయండి, లేదా ఒక ఎంపికను ఎంచుకోండి.'],
  'My deadline': ['என் கடைசி தேதி', 'నా గడువు తేదీ'],
  'Use this date': ['இந்தத் தேதியைத் தேர்ந்தெடு', 'ఈ తేదీని ఎంచుకోండి'],
  'Use the deadline I mentioned': ['நான் சொன்ன கடைசி தேதியைப் பயன்படுத்து', 'నేను చెప్పిన గడువును ఉపయోగించండి'],
  'No deadline? Pick a practice period.': ['கடைசி தேதி இல்லையா? பயிற்சி காலத்தைத் தேர்ந்தெடுக்கவும்.', 'గడువు లేదా? ప్రాక్టీస్ కాలాన్ని ఎంచుకోండి.'],
  'Practice time': ['பயிற்சி நேரம்', 'ప్రాక్టీస్ సమయం'],
  'Duration': ['நேர அளவு', 'వ్యవధి'],
  'Save time': ['நேரத்தைச் சேமிக்கவும்', 'సమయం సేవ్ చేయండి'],
  'Skip for now': ['இப்போதைக்குத் தவிர்க்கவும்', 'ప్రస్తుతానికి వదిలేయండి'],
  'Your own words': ['உங்கள் சொந்த வார்த்தைகளில்', 'మీ సొంత మాటల్లో'],
  'Record answer': ['பேசி பதில் சொல்லுங்கள்', 'మాట్లాడి సమాధానం ఇవ్వండి'],
  'Finish recording': ['பதிவை முடிக்கவும்', 'రికార్డింగ్ ముగించండి'],
  'Continue': ['தொடரவும்', 'కొనసాగించండి'],
  'Saving…': ['சேமிக்கிறது…', 'సేవ్ అవుతోంది…'],
  'Your plan will be ready after your first call.': ['முதல் அழைப்புக்குப் பிறகு உங்கள் திட்டம் தயாராகும்.', 'మొదటి కాల్ తర్వాత మీ ప్లాన్ సిద్ధమవుతుంది.'],
  'Start my 5-minute call': ['என் 5 நிமிட அழைப்பைத் தொடங்கு', 'నా 5 నిమిషాల కాల్ మొదలుపెట్టండి'],
  'Start practice': ['பயிற்சியைத் தொடங்கு', 'ప్రాక్టీస్ మొదలుపెట్టండి'],
  'Later': ['பிறகு', 'తర్వాత'],
  'Your answers are saved on this browser.': ['உங்கள் பதில்கள் இந்த உலாவியில் சேமிக்கப்பட்டன.', 'మీ సమాధానాలు ఈ బ్రౌజర్‌లో సేవ్ అయ్యాయి.'],
  // Minutes and progress cards
  'Free trial': ['இலவச சோதனை', 'ఉచిత ట్రయల్'],
  'Minutes bank': ['பயிற்சி நிமிடங்கள்', 'ప్రాక్టీస్ నిమిషాలు'],
  'Remaining time': ['மீதமுள்ள நேரம்', 'మిగిలిన సమయం'],
  'Practised today': ['இன்றைய பயிற்சி', 'ఈ రోజు ప్రాక్టీస్'],
  'Ends': ['முடிவு', 'ముగింపు'],
  'Daily practice opens again at ': ['அடுத்த பயிற்சி தொடங்கும் நேரம்: ', 'తదుపరి ప్రాక్టీస్ మొదలయ్యే సమయం: '],
  'You’ve used your trial calls.': ['உங்கள் சோதனை அழைப்புகள் முடிந்துவிட்டன.', 'మీ ట్రయల్ కాల్స్ అయిపోయాయి.'],
  'Your trial has ended.': ['உங்கள் சோதனைக் காலம் முடிந்தது.', 'మీ ట్రయల్ ముగిసింది.'],
  'Your plan has ended.': ['உங்கள் திட்டம் முடிந்தது.', 'మీ ప్లాన్ ముగిసింది.'],
  'You’ve used all your minutes.': ['உங்கள் நிமிடங்கள் அனைத்தும் முடிந்துவிட்டன.', 'మీ నిమిషాలన్నీ అయిపోయాయి.'],
  'Your call': ['உங்கள் அழைப்பு', 'మీ కాల్'],
  'You said': ['நீங்கள் சொன்னது', 'మీరు చెప్పింది'],
  'No spoken phrase was recorded this time.': ['இந்த முறை பேசிய வாக்கியம் எதுவும் பதிவாகவில்லை.', 'ఈసారి మాట్లాడిన వాక్యం ఏదీ నమోదు కాలేదు.'],
  'Added to your phrase list': ['உங்கள் வாக்கியப் பட்டியலில் சேர்க்கப்பட்டது', 'మీ వాక్యాల జాబితాలో చేరింది'],
  'English dial': ['ஆங்கில அளவு', 'ఇంగ్లీష్ స్థాయి'],
  'View my plan': ['என் திட்டத்தைப் பார்', 'నా ప్లాన్ చూడండి'],
  // Call screen
  'Take your time. You can also type your reply.': ['நிதானமாகப் பேசுங்கள். விரும்பினால் உங்கள் பதிலைத் தட்டச்சும் செய்யலாம்.', 'నెమ్మదిగా మాట్లాడండి. కావాలంటే మీ సమాధానం టైప్ కూడా చేయవచ్చు.'],
  'Our time is up. Thanks for practising with me!': ['இன்றைய நேரம் முடிந்தது. மீண்டும் பேசுவோம்!', 'ఈ రోజు సమయం అయిపోయింది. మళ్లీ మాట్లాడుకుందాం!'],
};

// Strings that carry numbers.
const PATTERNS = [
  [/^Question (\d+) of 5$/, (m) => ['கேள்வி ' + m[1] + ' / 5', 'ప్రశ్న ' + m[1] + ' / 5']],
  [/^(\d+) days$/, (m) => [m[1] + ' நாட்கள்', m[1] + ' రోజులు']],
  [/^(\d+) minutes$/, (m) => [m[1] + ' நிமிடங்கள்', m[1] + ' నిమిషాలు']],
  [/^(\d+) trial calls left · up to (.+) each$/, (m) => [m[1] + ' சோதனை அழைப்புகள் மீதம் · ஒவ்வொன்றும் ' + m[2] + ' வரை', m[1] + ' ట్రయల్ కాల్స్ మిగిలాయి · ఒక్కోటి ' + m[2] + ' వరకు']],
];

const index = { Tamil: 0, Telugu: 1 };

// The Tamil or Telugu text for an English string, or null.
export function localize(en, language) {
  const i = index[language];
  if (i === undefined) return null;
  if (T[en]) return T[en][i];
  for (const [re, make] of PATTERNS) {
    const m = re.exec(en);
    if (m) return make(m)[i];
  }
  return null;
}

// The mentor flow's say(): English, Hindi, or the learner's language with English after it.
export function sayFor(language) {
  return (en, hi) => {
    if (language === 'English') return en;
    if (language === 'Hindi') return hi;
    const local = localize(en, language);
    return local ? local + ' / ' + en : hi + ' / ' + en;
  };
}

export const startLine = {
  Tamil: 'நாம் தமிழ் மற்றும் ஆங்கிலத்தில் தொடங்குவோம். / We’ll start in Tamil and English.',
  Telugu: 'మనం తెలుగు మరియు ఇంగ్లీష్‌లో మొదలుపెడదాం. / We’ll start in Telugu and English.',
};
