// First-time flow helpers (all by voice): name, level check → starting dial, daily call time.
// Works without any key; with an LLM key the AI helps with names and level (see brain.js).
import { PAIRS } from './languages.js';

const norm = (t) => String(t || '').toLowerCase().normalize('NFC');
const tokens = (t) => norm(t).split(/[^\p{L}\p{M}']+/u).filter(Boolean);

// ---------- Names ----------

// Rough Devanagari → Latin for names Chrome's hi-IN recogniser writes in Hindi script
// (आदित्य → Aditya, प्रिया → Priya, राहुल → Rahul).
const DEV_VOWELS = { अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऋ: 'ri' };
const DEV_MATRAS = { 'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri', 'ॉ': 'o' };
const DEV_CONS = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n', ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n', प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh',
  ष: 'sh', स: 's', ह: 'h', क़: 'q', ख़: 'kh', ग़: 'g', ज़: 'z', फ़: 'f', ड़: 'd', ढ़: 'rh',
};
export function devanagariToLatin(word) {
  const chars = [...String(word).normalize('NFC')];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const next = chars[i + 1];
    if (DEV_VOWELS[c]) out += DEV_VOWELS[c];
    else if (DEV_CONS[c] !== undefined) {
      out += DEV_CONS[c];
      if (next === '्') i++; // virama: no vowel
      else if (DEV_MATRAS[next]) {
        out += DEV_MATRAS[next];
        i++;
      } else if (next !== '़' && (i < chars.length - 1 || chars[i - 1] === '्')) {
        out += 'a'; // inherent vowel: dropped at the end of a word, except after a joined consonant (आदित्य → Aditya)
      }
    } else if (c === 'ं' || c === 'ँ') out += 'n';
    else if (c === 'ः') out += 'h';
    else if (/[a-z]/i.test(c)) out += c;
  }
  return out;
}

const NOT_NAMES = new Set(
  ('hi hello hey hii kiki ji my name is naam mera mere main mein hoon hu hun hai i am im it its this here ok okay yes haan han na nahi sorry ' +
    'myself call me side speaking good morning evening namaste namaskar vanakkam why what want job work travel family because ' +
    'english hindi tamil kannada learning learn speak friend dost good fine thanks thank you please the a an mujhe aap tum ' +
    'हाय हेलो नाम मेरा है हूं हूँ मैं जी किकी कीकी कुकी माय नेम इज आई एम दिस कॉल मी मायसेल्फ हियर नमस्ते').split(/\s+/),
);

const cap = (w) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w);

function cleanName(raw) {
  if (!raw) return null;
  let w = String(raw).replace(/[^\p{L}\p{M}'-]/gu, '');
  if (NOT_NAMES.has(w)) return null; // checked before transliterating ("माय" isn't the name "May")
  if (/[ऀ-ॿ]/.test(w)) w = devanagariToLatin(w);
  if (!w || w.length < 2 || w.length > 20 || NOT_NAMES.has(w.toLowerCase())) return null;
  return cap(w);
}

// "My name is Riya", "I'm Aditya", "mera naam Riya hai", "मेरा नाम रिया है", "main Rahul hoon",
// "en peyar Kavya", "nanna hesaru Ravi", or just "Riya" / "Riya Sharma".
export function extractName(text) {
  const t = String(text || '').trim();
  const patterns = [
    /\bmy name(?:'s| is)\s+([\p{L}\p{M}'-]+)/iu,
    /\b(?:i am|i'm|im|this is|it's|its|myself|call me|you can call me)\s+([\p{L}\p{M}'-]+)/iu,
    /\b([\p{L}\p{M}'-]+)\s+(?:this side|here|speaking)\b/iu,
    /\b(?:mera|mere|mero)\s+naam\s+([\p{L}\p{M}'-]+)/iu,
    /मेरा\s+नाम\s+([\p{L}\p{M}]+)/u,
    // English spoken into Hindi recognition: "माय नेम इज हिमा", "आई एम हिमा", "दिस इज हिमा"
    /(?:माय|मै)\s+नेम\s+(?:इज़?|इस|ज़)\s+([\p{L}\p{M}]+)/u,
    /(?:आई\s+एम|आयम|दिस\s+इज़?|मायसेल्फ)\s+([\p{L}\p{M}]+)/u,
    /\bmain\s+([\p{L}\p{M}'-]+)\s+(?:hoon|hun|hu)\b/iu,
    /मैं\s+([\p{L}\p{M}]+)\s+(?:हूं|हूँ|हु)/u,
    /\b(?:en|enn|yen|ennoda)\s+(?:peyar|peru|per)\s+([\p{L}\p{M}'-]+)/iu,
    /\bnanna\s+hesaru\s+([\p{L}\p{M}'-]+)/iu,
    /\bnaam\s+([\p{L}\p{M}'-]+)\s+hai\b/iu,
    /नाम\s+([\p{L}\p{M}]+)\s+है/u,
  ];
  for (const re of patterns) {
    const m = t.match(re);
    const name = m && cleanName(m[1]);
    if (name) return name;
  }
  // A short answer is probably just the name ("Riya", "Riya Sharma", "Hello Kiki, Riya").
  const words = t.split(/[\s,.!?।]+/).filter(Boolean);
  if (words.length <= 4) {
    for (const w of words) {
      const name = cleanName(w);
      if (name) return name;
    }
  }
  return null;
}

// ---------- Level check → starting dial ----------

// Romanised Hindi/Hinglish words (not English).
const HINGLISH = new Set(
  ('hai hain tha thi the mujhe mujhko main mai mera meri mere mein kuch nahi nahin na ka ki ke ko ne se aur toh bhi kya kyun kyunki ' +
    'aaj kal abhi phir woh wo yeh ye hum tum aap apna apni gaya gayi gaye kiya kiye karna karta karti kar raha rahi rahe hoon hu ' +
    'bahut accha achha acha theek thik haan han ji bas sab koi kaun kaise kab kahan yahan wahan din raat subah shaam khana khaya ' +
    'ghar dost log paise kaam naukri padhai baat bol bola bolna dekha dekho chalo chal ho hua hui laga lagta waise matlab').split(/\s+/),
);
// English words as Chrome's hi-IN recogniser writes them in Devanagari.
const ENGLISH_IN_DEVANAGARI = new Set('आई टू द एंड इज इज़ माय वेंट गो ऑफिस टुडे यू दैट सो बट वाज़ वॉज़ एम हैव डे गुड वेरी नाइस वर्क'.split(' '));
const KANNADA_ROMAN = new Set(
  ('naanu nanna nimma neevu ide illa hogi hogu hode banni chennagi chennagide oota maadi maadide enu yaake beku houdu alva sakkath ' +
    'swalpa gottilla gottu hesaru kelsa mane naale ivattu nodi heli kodi bandu').split(/\s+/),
);

function isTargetWord(word, target) {
  const latin = /^[a-z']+$/.test(word);
  if (target === 'English') return latin ? !HINGLISH.has(word) : ENGLISH_IN_DEVANAGARI.has(word);
  if (target === 'Hindi') return /[ऀ-ॿ]/.test(word) ? !ENGLISH_IN_DEVANAGARI.has(word) : HINGLISH.has(word);
  if (target === 'Kannada') return /[ಀ-೿]/.test(word) || KANNADA_ROMAN.has(word);
  return false;
}

const DONT_KNOW = /nahi aata|nahin aata|nahi aati|don'?t know|dont know|no idea|kuch nahi|pata nahi|skip|theriyadhu|gottilla/i;

// Share of the person's words that are in the language they're learning (0…1).
export function estimateTargetShare(text, target) {
  if (DONT_KNOW.test(text)) return 0;
  const ws = tokens(text);
  if (!ws.length) return 0;
  return ws.filter((w) => isTargetWord(w, target)).length / ws.length;
}

// Starting dial from that share: mostly target language → Kiki starts with more of it.
export function dialFromShare(share) {
  if (share >= 0.75) return 40;
  if (share >= 0.4) return 30;
  if (share >= 0.15) return 20;
  return 10;
}

// ---------- Daily call time ----------

const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, che: 6, saat: 7, aath: 8, nau: 9, das: 10, gyarah: 11, barah: 12,
  एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, छः: 6, सात: 7, आठ: 8, नौ: 9, दस: 10, ग्यारह: 11, बारह: 12,
};
const PERIOD = [
  { re: /morning|subah|savere|kaalai|बजे सुबह|सुबह|ಬೆಳಿಗ್ಗೆ|காலை/i, period: 'am', vague: '08:00' },
  { re: /afternoon|dopahar|dopeher|madhiyam|दोपहर|மதியம்/i, period: 'pm', vague: '13:00' },
  { re: /evening|shaam|sham|saayangaalam|saayangalam|शाम|மாலை|ಸಂಜೆ/i, period: 'pm', vague: '18:30' },
  { re: /night|raat|raathiri|rathri|रात|இரவு|ರಾತ್ರಿ/i, period: 'pm', vague: '21:00' },
];
const SKIP_TIME = /skip|baad mein|later|kabhi bhi|anytime|any time|pata nahi|don'?t know|not sure|abhi nahi/i;

/** → { time: 'HH:MM' | null, skipped: boolean } */
export function parseCallTime(text) {
  const t = norm(text);
  const period = PERIOD.find((p) => p.re.test(t));
  let hour = null;
  let minute = 0;
  const m = t.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/);
  if (m) {
    hour = Number(m[1]);
    minute = m[2] ? Number(m[2]) : 0;
    if (m[3]?.startsWith('p') && hour < 12) hour += 12;
    if (m[3]?.startsWith('a') && hour === 12) hour = 0;
  } else {
    const word = tokens(t).find((w) => NUMBER_WORDS[w]);
    if (word) hour = NUMBER_WORDS[word];
  }
  if (/\bsaade\b|\bsade\b|साढ़े|half past/.test(t) && hour !== null) minute = 30;
  if (hour !== null && !m?.[3]) {
    if (period?.period === 'pm' && hour < 12) hour += 12;
    else if (!period && hour >= 1 && hour <= 6) hour += 12; // "7 baje" with no period: assume evening for 1–6
  }
  if (hour !== null && hour >= 0 && hour <= 23 && minute < 60) {
    return { time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, skipped: false };
  }
  if (period) return { time: period.vague, skipped: false };
  return { time: null, skipped: true, understood: SKIP_TIME.test(t) };
}

// "18:30" → "shaam 6:30" (Hindi) / "6:30 pm" (English) / "saayangaalam 6:30" (Tamil)
export function sayTime(hhmm, mother = 'Hindi') {
  const [h, m] = hhmm.split(':').map(Number);
  const h12 = h % 12 || 12;
  const clock = m ? `${h12}:${String(m).padStart(2, '0')}` : `${h12}`;
  if (mother === 'English') return `${clock} ${h < 12 ? 'am' : 'pm'}`;
  const part =
    mother === 'Tamil'
      ? h < 12 ? 'kaalai' : h < 16 ? 'madhiyam' : h < 20 ? 'saayangaalam' : 'raathiri'
      : h < 12 ? 'subah' : h < 16 ? 'dopahar' : h < 20 ? 'shaam' : 'raat';
  return `${part} ${clock}${mother === 'Tamil' ? '' : ' baje'}`;
}

// ---------- What Kiki says in the first-time flow ----------

export const INTRO = [
  "Hi, I’m Kiki, your language practice partner.",
  "Send me a voice note. When would you like speaking to feel a little easier?",
];

function motherOf(pair) {
  return PAIRS[pair]?.mother || 'Hindi';
}

const L = {
  Hindi: {
    askLevel: (target) => `Ab ek kaam karo: apne din ke baare mein ${target} mein do-teen line bolo, jitna aata hai. Galti ki koi tension nahi!`,
    level: (target, mother, dial) =>
      dial >= 40
        ? `Wah, aapki ${target} already achhi hai! Main ${dial}% ${target} se shuru karungi.`
        : dial >= 20
          ? `Badiya! Hum ${dial}% ${target} aur baaki ${mother} se shuru karte hain.`
          : `Koi baat nahi, aaram se shuru karenge: ${dial}% ${target}, baaki ${mother}. Dheere dheere badhayenge!`,
    askTime: 'Aur roz kab call karun? Subah, shaam ya raat?',
    timeSet: (when) => `Done! Roz ${when} call karungi.`,
    timeSkip: 'Koi baat nahi, jab mann ho Settings mein time set kar lena.',
  },
  Tamil: {
    askLevel: (target) => `Ippo konjam ${target}-la pesunga: aaj ka din kaisa tha? Mistakes paravaillai!`,
    level: (target, mother, dial) =>
      dial >= 40
        ? `Super, ungaloda ${target} already nalla irukku! ${dial}% ${target}-la start pannalaam.`
        : dial >= 20
          ? `Nalla irukku! ${dial}% ${target}, meedhi ${mother}-la start pannalaam.`
          : `Paravaillai, mella start pannalaam: ${dial}% ${target}, meedhi ${mother}.`,
    askTime: 'Dhinamum eppo call pannanum? Kaalai, saayangaalam, illa raathiri?',
    timeSet: (when) => `Done! Dhinamum ${when}-ku call panren.`,
    timeSkip: 'Paravaillai, Settings-la eppo venumnaalum time set pannalaam.',
  },
  English: {
    askLevel: (target) => `Now tell me about your day in ${target}, as much as you can. Mistakes are totally fine!`,
    level: (target, mother, dial) =>
      dial >= 40
        ? `Wow, your ${target} is already good! I'll start with ${dial}% ${target}.`
        : dial >= 20
          ? `Nice! We'll start with ${dial}% ${target} and the rest in ${mother}.`
          : `No problem, we'll go slowly: ${dial}% ${target}, the rest in ${mother}. Dheere dheere!`,
    askTime: 'And when should I call you every day? Morning, evening or night?',
    timeSet: (when) => `Done! I'll call you every day at ${when}.`,
    timeSkip: 'No problem, you can set a time in Settings whenever you like.',
  },
};

export const firstRunSay = {
  afterName: (name) =>
    name
      ? `Nice to meet you, ${name}! Ab batao, aapko English seekhni hai ya Hindi? Do you want to learn English or Hindi?`
      : 'Koi baat nahi! Ab batao, aapko English seekhni hai ya Hindi? Do you want to learn English or Hindi?',
  askLevel: (pair) => L[motherOf(pair)].askLevel(PAIRS[pair].target),
  level: (pair, dial) => L[motherOf(pair)].level(PAIRS[pair].target, PAIRS[pair].mother, dial),
  askTime: (pair) => L[motherOf(pair)].askTime,
  timeSet: (pair, hhmm) => L[motherOf(pair)].timeSet(sayTime(hhmm, motherOf(pair))),
  timeSkip: (pair) => L[motherOf(pair)].timeSkip,
  // Once they've picked a language, Kiki tells them a little about herself (same persona as on calls).
  kikiIntro: (pair) => INTRO_ME[motherOf(pair)](PAIRS[pair].target),
  askGoalAfterIntro: (pair) => ASK_GOAL_AFTER_INTRO[motherOf(pair)](PAIRS[pair].target),
};

const INTRO_ME = {
  Hindi: (target) =>
    `${target}, wah! Waise pehle mere baare mein thoda sun lo. Main Kiki hoon, 24 saal ki, Pune se. Ek chhote se design studio mein kaam karti hoon, ` +
    'aur ghar pe meri ek bahut lazy billi hai, Biscuit. Cutting chai, purane gaane aur pani puri, bas yahi meri life hai, haha! Aur haan, khana main bahut bura banati hoon.',
  Tamil: (target) =>
    `${target}, super! Mudhalla ennai pathi konjam sollaren. Naan Kiki, 24 vayasu, Pune-la irukken. Oru chinna design studio-la velai seiyren, ` +
    'veetla Biscuit-nu oru romba lazy poonai irukku. Cutting chai, pazhaya Bollywood paattu, pani puri, idhu dhaan en life, haha! Aana samaiyal mattum enakku varave varadhu.',
  English: (target) =>
    `${target}, how lovely! Pehle mera intro: mera naam Kiki hai, that means "my name is Kiki". I'm 24, from Pune. I work at a small design studio, ` +
    "and I live with a very lazy cat called Biscuit. Cutting chai, old Bollywood songs and pani puri, that's my whole personality, haha! And I'm a terrible cook.",
};

const ASK_GOAL_AFTER_INTRO = {
  Hindi: (target) => `Ab tumhari baari! ${target} kyun seekhni hai? Job, travel, ya dosto ke liye?`,
  Tamil: (target) => `Ippo unga turn! ${target} yen kathukkanum? Job, travel, illa friends-ku?`,
  English: (target) => `Ab aapki baari, your turn! Why do you want to learn ${target}? Work, travel, or family?`,
};
