// Onboarding by voice with simple keyword detection (works with no keys).
// Handles romanised Hinglish, Devanagari (Chrome's hi-IN output), Tamil and Kannada script.
import { PAIRS } from './languages.js';

const LATIN = /^[a-z' ]+$/;

function norm(text) {
  return String(text || '').toLowerCase().normalize('NFC');
}

function tokens(text) {
  return norm(text).split(/[^\p{L}\p{M}']+/u).filter(Boolean);
}

// Latin keywords match whole words; other scripts match as substrings
// (Indic words take suffixes, e.g. "इंग्लिश" in "इंग्लिशमें").
function has(text, keywords) {
  const t = norm(text);
  return keywords.some((kw) => {
    if (LATIN.test(kw)) return new RegExp(`(^|[^a-z])${kw}([^a-z]|$)`).test(t);
    return t.includes(kw);
  });
}

const LANG_WORDS = {
  English: ['english', 'inglish', 'angrezi', 'angreji', 'angrezee', 'इंग्लिश', 'इंगलिश', 'अंग्रेज़ी', 'अंग्रेजी', 'ஆங்கிலம்', 'இங்கிலீஷ்', 'ಇಂಗ್ಲಿಷ್', 'ಇಂಗ್ಲೀಷ್'],
  Hindi: ['hindi', 'हिंदी', 'हिन्दी', 'இந்தி', 'ஹிந்தி', 'ಹಿಂದಿ'],
  Tamil: ['tamil', 'thamizh', 'tamizh', 'तमिल', 'தமிழ்', 'ತಮಿಳು'],
  Kannada: ['kannada', 'kanada', 'kannad', 'कन्नड़', 'कन्नड', 'कन्नडा', 'கன்னடம்', 'ಕನ್ನಡ'],
};

const LEARN_WORDS = ['learn', 'learning', 'seekh', 'seekhna', 'seekhni', 'sikhna', 'sikhni', 'seekhu', 'sikh', 'सीख', 'सिख', 'लर्न', 'kathu', 'kathukka', 'கத்து', 'கற்க', 'கற்று'];

// Words that show *how* the person is talking: English sentences vs Hindi/Hinglish ones.
// Chrome's hi-IN recogniser writes English speech in Devanagari ("आई वांट टू लर्न"), so both scripts count.
const ENGLISH_MARKERS = ['i', "i'm", 'im', 'want', 'wanna', 'would', 'like', 'learn', 'learning', 'speak', 'because', 'my', 'me', 'am', 'the', 'to', 'for', 'and', 'native', 'from',
  'आई', 'वांट', 'वॉन्ट', 'लर्न', 'स्पीक', 'बिकॉज़', 'बिकॉज', 'माय', 'टू', 'फॉर'];
const HINDI_MARKERS = ['mujhe', 'mujhko', 'main', 'mai', 'mein', 'hai', 'hain', 'hoon', 'hu', 'bolna', 'bolni', 'bolta', 'bolti', 'chahta', 'chahti', 'chahiye', 'liye', 'kyunki', 'meri', 'mera', 'aur', 'seekhna', 'seekhni', 'sikhna',
  'मुझे', 'मैं', 'है', 'हूं', 'हूँ', 'बोलना', 'बोलता', 'बोलती', 'चाहता', 'चाहती', 'चाहिए', 'लिए', 'क्योंकि', 'मेरी', 'मेरा', 'सीखना', 'सीखनी'];

function count(text, markers) {
  const ts = tokens(text);
  return ts.filter((w) => markers.includes(w)).length;
}

// Index of the last mention of a language (to break ties: "English to Hindi" → Hindi is the target).
function lastMention(text, kws) {
  const t = norm(text);
  return Math.max(...kws.map((kw) => t.lastIndexOf(kw)));
}

// Returns 'hi-en' | 'ta-hi' | 'hi-kn' | 'en-hi' | null.
export function detectPair(text, sttLang) {
  const m = Object.fromEntries(Object.entries(LANG_WORDS).map(([lang, kws]) => [lang, has(text, kws)]));
  const tamilSpeaker = sttLang === 'ta-IN' || /[஀-௿]/.test(text);
  const en = count(text, ENGLISH_MARKERS);
  const hi = count(text, HINDI_MARKERS);
  const englishSpeaker = en > hi && !tamilSpeaker;

  if (m.Tamil && m.Hindi) return 'ta-hi';
  if (m.Kannada) return 'hi-kn';
  if (m.English && m.Hindi) {
    // Explicit direction: "Hindi to English", "English se Hindi", "English → Hindi"
    const dir = norm(text).match(/(english|hindi|इंग्लिश|अंग्रेजी|अंग्रेज़ी|हिंदी|हिन्दी)\s*(?:to|se|से|टू|->|→)\s*(english|hindi|इंग्लिश|अंग्रेजी|अंग्रेज़ी|हिंदी|हिन्दी)/);
    if (dir) {
      const isHindi = (w) => /hindi|हिंदी|हिन्दी/.test(w);
      if (!isHindi(dir[1]) && isHindi(dir[2])) return 'en-hi';
      if (isHindi(dir[1]) && !isHindi(dir[2])) return 'hi-en';
    }
    // "I speak English and want to learn Hindi" vs "Main Hindi bolta hoon, English seekhni hai"
    const target = norm(text).match(/\b(?:learn|practi[cs]e|improve)\s+(?:my\s+)?(english|hindi)\b/);
    if (target) return target[1] === 'english' ? 'hi-en' : 'en-hi';
    if (en !== hi) return englishSpeaker ? 'en-hi' : 'hi-en';
    return lastMention(text, LANG_WORDS.Hindi) > lastMention(text, LANG_WORDS.English) ? 'en-hi' : 'hi-en';
  }
  if (m.English) return 'hi-en';
  if (m.Hindi) {
    if (tamilSpeaker) return 'ta-hi';
    if (englishSpeaker || (sttLang === 'en-IN' && hi === 0)) return 'en-hi';
    // "Hindi" alone could be the mother tongue ("main Hindi bolta hoon"): only treat it
    // as the target when they say they want to learn it.
    return has(text, LEARN_WORDS) ? 'ta-hi' : null;
  }
  if (m.Tamil) return 'ta-hi';
  return null;
}

// Goal categories, in priority order. `phrase` is how Kiki says it back.
const GOALS = [
  { key: 'interview', label: 'Job interview', phrase: { hi: 'Interview', ta: 'Interview', en: 'your interview' },
    words: ['interview', 'intervew', 'interviews', 'इंटरव्यू', 'इंटरव्यु', 'इंटरवियू', 'இன்டர்வியூ', 'இண்டர்வியூ', 'ಇಂಟರ್ವ್ಯೂ'] },
  { key: 'abroad', label: 'Moving abroad', phrase: { hi: 'Abroad jaane', ta: 'Abroad pogradhu', en: 'moving abroad' },
    words: ['abroad', 'videsh', 'foreign', 'canada', 'usa', 'america', 'uk', 'london', 'dubai', 'australia', 'germany', 'विदेश', 'अमेरिका', 'कनाडा', 'दुबई', 'லண்டன்', 'வெளிநாடு'] },
  { key: 'move', label: 'Moving to a new place', phrase: { hi: 'Naye sheher', ta: 'Pudhu ooru', en: 'your move' },
    words: ['shift', 'shifting', 'moving', 'move', 'bangalore', 'bengaluru', 'chennai', 'delhi', 'mumbai', 'transfer', 'relocate', 'relocating', 'बैंगलोर', 'बेंगलुरु', 'बेंगलुरू', 'शिफ्ट', 'दिल्ली', 'मुंबई', 'பெங்களூரு', 'டெல்லி', 'மும்பை'] },
  { key: 'job', label: 'Getting a job', phrase: { hi: 'Job', ta: 'Velai', en: 'your job hunt' },
    words: ['job', 'jobs', 'naukri', 'naukari', 'placement', 'placements', 'career', 'नौकरी', 'जॉब', 'प्लेसमेंट', 'velai', 'வேலை'] },
  { key: 'studies', label: 'Studies', phrase: { hi: 'Padhai', ta: 'Padippu', en: 'your studies' },
    words: ['college', 'exam', 'exams', 'study', 'studies', 'padhai', 'padai', 'school', 'university', 'पढ़ाई', 'पढाई', 'कॉलेज', 'परीक्षा', 'padippu', 'படிப்பு', 'காலேஜ்'] },
  { key: 'family', label: 'Talking with family', phrase: { hi: 'Family se baat', ta: 'Family', en: 'talking with family' },
    words: ['family', 'parents', 'in-laws', 'inlaws', 'wife', 'husband', 'partner', 'grandparents', 'grandma', 'nani', 'dadi', 'parivaar', 'parivar', 'परिवार', 'फैमिली', 'குடும்பம்'] },
  { key: 'travel', label: 'Travel', phrase: { hi: 'Travel', ta: 'Travel', en: 'travelling' },
    words: ['travel', 'travelling', 'traveling', 'trip', 'holiday', 'vacation', 'tour', 'visit', 'visiting', 'ghoomna', 'ghumna', 'घूमना', 'ट्रैवल', 'பயணம்'] },
  { key: 'work', label: 'Work', phrase: { hi: 'Kaam', ta: 'Office', en: 'work' },
    words: ['office', 'work', 'kaam', 'boss', 'client', 'clients', 'meeting', 'meetings', 'ऑफिस', 'काम', 'बॉस', 'ஆபீஸ்'] },
  { key: 'friends', label: 'Talking with friends', phrase: { hi: 'Dosto se baat', ta: 'Friends', en: 'chatting with friends' },
    words: ['friends', 'friend', 'dost', 'dosto', 'doston', 'दोस्त', 'दोस्तों', 'நண்பர்கள்'] },
  { key: 'confidence', label: 'Speaking with confidence', phrase: { hi: 'Confidence', ta: 'Confidence', en: 'confidence' },
    words: ['confidence', 'confident', 'darr', 'dar', 'hesitation', 'कॉन्फिडेंस', 'डर', 'பயம்'] },
];

export const GOAL_CHOICES = GOALS.slice(0, 4).map(({ key, label }) => ({ key, label }));

export function detectGoal(text) {
  return GOALS.find((g) => has(text, g.words)) || null;
}

export function goalByKey(key) {
  return GOALS.find((g) => g.key === key) || null;
}

export function goalByLabel(label) {
  return GOALS.find((g) => g.label === label) || null;
}

// Opportunistic: "my name is Riya" / "mera naam Riya hai" / "मेरा नाम रिया है".
export function detectName(text) {
  const t = String(text || '');
  const m =
    t.match(/\bmy name is\s+([\p{L}]+)/iu) ||
    t.match(/\b(?:mera|mere)\s+naam\s+([\p{L}]+)/iu) ||
    t.match(/मेरा\s+नाम\s+([\p{L}\p{M}]+)/u) ||
    t.match(/\b(?:en|yen|enn)\s+peru?\s+([\p{L}]+)/iu);
  if (!m) return null;
  const name = m[1];
  if (/^(hai|he|is|h)$/i.test(name)) return null;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

const NO_WORDS = ['no', 'nope', 'nahi', 'nahin', 'nai', 'later', 'mat', 'dont', "don't", 'illa', 'illai', 'vendam', 'venam', 'apram', 'नहीं', 'नही', 'बाद', 'இல்ல', 'இல்லை', 'வேண்டாம்', 'அப்புறம்', 'ಬೇಡ'];
const YES_WORDS = ['yes', 'yeah', 'yep', 'ya', 'haan', 'haa', 'ha', 'han', 'hanji', 'ji', 'ok', 'okay', 'sure', 'chalo', 'call', 'karo', 'kar', 'aama', 'seri', 'sari', 'हाँ', 'हां', 'हा', 'जी', 'ठीक', 'चलो', 'करो', 'कॉल', 'ஆமா', 'ஆமாம்', 'சரி', 'ಹೌದು', 'ಸರಿ'];

export function isNo(text) {
  const t = norm(text);
  if (/not now|baad mein|baad me|abhi nahi/.test(t)) return true;
  return tokens(t).some((w) => NO_WORDS.includes(w));
}

export function isYes(text) {
  return !isNo(text) && tokens(text).some((w) => YES_WORDS.includes(w));
}

export function isCallRequest(text) {
  return has(text, ['call', 'phone', 'baat', 'कॉल', 'फोन', 'बात', 'கால்', 'பேசலாம்']);
}

// ---- What Kiki says (romanised so the browser's Indian-English voice reads it naturally) ----
const LINES = {
  hi: {
    askGoal: (target) => `${target}, wah! Aur kyun seekhni hai? Job, travel, ya dosto ke liye?`,
    confirm: (target, goal) =>
      goal ? `${goal.phrase.hi} ke liye ${target}? Bahut badiya! Hum saath mein practise karenge.`
           : `Achha, samajh gayi! ${target} hum saath mein practise karenge, bina tension.`,
    offer: 'Shall I call you now? Bas 5 minute.',
    notNow: "Koi baat nahi! Jab mann ho, bas bolo 'call me'.",
    letsCall: 'Chalo, call pe baat karte hain!',
  },
  ta: {
    askGoal: (target) => `${target}, super! Yen ${target} kathukkanum? Velai, travel, illa friends-ku?`,
    confirm: (target, goal) =>
      goal ? `${goal.phrase.ta}-ku ${target}? Romba nalla! Saath mein practise karenge.`
           : `Purinjudhu! ${target} saath mein practise pannalaam, tension illama.`,
    offer: 'Ippo call pannalaama? Bas 5 minute.',
    notNow: "Paravaillai! Ready-aa irundha 'call me' sollunga.",
    letsCall: 'Vaanga, call-la pesalaam!',
  },
  // English speakers learning Hindi: mostly English, sprinkled with easy Hindi.
  en: {
    askGoal: (target) => `${target}, how lovely! Kyun? Why do you want to learn it? Work, travel, or family?`,
    confirm: (target, goal) =>
      goal ? `${target} for ${goal.phrase.en}? Bahut accha! We'll practise together, step by step.`
           : `Got it! ${target} it is. Hum saath mein practise karenge, no pressure.`,
    offer: 'Shall I call you now? Bas 5 minute, just five minutes.',
    notNow: "No problem! Whenever you're ready, just say 'call me'.",
    letsCall: "Chalo, let's practise on a call!",
  },
};

function lines(pair) {
  const mother = pair && PAIRS[pair]?.mother;
  if (mother === 'Tamil') return LINES.ta;
  if (mother === 'English') return LINES.en;
  return LINES.hi;
}

export const GREETING = "Hi! I'm Kiki. Which language do you want to speak, and why?";
export const NOT_HEARD = 'Kuch suna nahi! Mic ko daba ke rakho aur bolo.';
export const NOT_UNDERSTOOD =
  'Sorry, samajh nahi aaya. English seekhni hai ya Hindi? Do you want to learn English or Hindi? Neeche button bhi hai.';

export const say = {
  askGoal: (pair) => lines(pair).askGoal(PAIRS[pair].target),
  confirm: (pair, goal) => lines(pair).confirm(PAIRS[pair].target, goal),
  offer: (pair) => lines(pair).offer,
  notNow: (pair) => lines(pair).notNow,
  letsCall: (pair) => lines(pair).letsCall,
};
