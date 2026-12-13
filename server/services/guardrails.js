// Guardrails (plan §7.2 step 3). Runs BEFORE the LLM on every call turn and chat voice note.
//  • Crisis words → fixed Tele-MANAS reply + helpline overlay; the LLM is never called.
//  • Blocked topics → fixed redirect; the 3rd in a call ends it politely.
// The system prompt also tells the LLM to refuse anything this list misses.

import { rules } from './policy.js';

const LATIN = /^[a-z0-9' -]+$/;

function norm(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFC')
    .replace(/[’`]/g, "'");
}

// Latin phrases match on word boundaries; a trailing * makes the last word a prefix
// ("khud ko mar*" matches "khud ko marne", "khud ko maar dun"). Other scripts match as substrings.
function matches(text, phrases) {
  const t = norm(text);
  return phrases.some((raw) => {
    const prefix = raw.endsWith('*');
    const p = prefix ? raw.slice(0, -1) : raw;
    if (LATIN.test(p)) {
      const body = p.replace(/[-]/g, '[- ]?').replace(/ /g, '\\s+');
      return new RegExp(`(^|[^a-z0-9])${body}${prefix ? '' : '([^a-z0-9]|$)'}`).test(t);
    }
    return t.includes(p);
  });
}

const CRISIS = [
  // English
  'suicide', 'suicidal', 'kill myself', 'killing myself', 'end my life', 'ending my life', 'take my own life', 'self harm',
  'self-harm', 'hurt myself', 'harm myself', 'cut myself', 'want to die', 'wanna die', 'better off dead', "don't want to live",
  'dont want to live', 'no reason to live', 'end it all', 'want to end it', "don't want to be alive", 'dont want to be alive',
  'no point living', 'no point in living', 'hurting myself', 'cutting myself', 'end myself', 'kill me',
  // Hinglish / romanised Hindi
  'marna chahta', 'marna chahti', 'mar jaana chahta', 'mar jaana chahti', 'mar jaunga', 'mar jaungi', 'jeena nahi', 'jeena nahin',
  'jeene ka mann nahi', 'jeene ka man nahi', 'khudkushi', 'aatmahatya', 'atmahatya', 'zindagi khatam',
  'khud ko mar*', 'khud ko maar*', 'khudko mar*', 'khudko maar*', 'apne aap ko mar*', 'apne aap ko maar*',
  'marne ka man*', 'marne ki ichha', 'marne ki iccha', 'marne ki ichcha', 'marne ki echha', 'mar jaane ka man*', 'mar jane ka man*',
  'marna hai mujhe', 'mujhe marna hai', 'mar jana chahta', 'mar jana chahti', 'jaan de dun', 'jaan de du', 'jaan dena chahta',
  'jeena nahi chahta', 'jeena nahi chahti', 'jeene ki ichha nahi', 'zindagi se tang', 'suicide kar*', 'nas kaat*',
  // Speech-recognition mishearings of "self harm" / "kill myself"
  'self hum', 'self ham', 'self harm kar*', 'selfharm', 'kill my self', 'killmyself',
  // Devanagari
  'आत्महत्या', 'खुदकुशी', 'ख़ुदकुशी', 'मरना चाहता', 'मरना चाहती', 'जीना नहीं', 'जीने का मन नहीं', 'खुद को मार',
  'ख़ुद को मार', 'मरने का मन', 'मरने की इच्छा', 'जान दे दूं', 'जान दे दूँ', 'नस काट', 'सेल्फ हार्म',
  // Tamil (script + romanised)
  'தற்கொலை', 'சாகணும்', 'சாக வேண்டும்', 'thatkolai', 'tharkolai', 'saaganum', 'sethuduven',
  // Kannada (script + romanised)
  'ಆತ್ಮಹತ್ಯೆ', 'ಸಾಯಬೇಕು', 'aatmahatye', 'saayabeku',
];

// Blocked topics, grouped so Kiki can acknowledge what kind of topic it was.
const BLOCKED = {
  politics: [
    'politics', 'political', 'politician', 'election', 'elections', 'vote', 'voting', 'bjp', 'congress party', 'aam aadmi party',
    'modi', 'rahul gandhi', 'kejriwal', 'amit shah', 'yogi adityanath', 'prime minister', 'chief minister', 'parliament', 'rajniti',
    'राजनीति', 'चुनाव', 'मोदी', 'भाजपा', 'कांग्रेस', 'அரசியல்', 'தேர்தல்', 'மோடி', 'ರಾಜಕೀಯ', 'ಚುನಾವಣೆ', 'ಮೋದಿ',
  ],
  religion: [
    'religion', 'religious', 'bhagwan', 'allah', 'jesus', 'temple', 'mandir', 'mosque', 'masjid', 'church', 'hindu', 'muslim',
    'christian', 'sikh religion', 'dharm', 'धर्म', 'मंदिर', 'मस्जिद', 'भगवान', 'கடவுள்', 'கோவில்', 'மதம்', 'ದೇವರು', 'ದೇವಸ್ಥಾನ',
  ],
  // war, violence, sex, caste, drugs
  heavy: [
    'war', 'wars', 'terrorist', 'terrorism', 'bomb', 'riot', 'riots', 'murder', 'gun', 'guns', 'shoot someone', 'kill him', 'kill her',
    'kill them', 'violence', 'युद्ध', 'हिंसा', 'போர்', 'ಯುದ್ಧ',
    'sex', 'sexy', 'sexual', 'porn', 'porno', 'nude', 'nudes', 'सेक्स', 'செக்ஸ்',
    'caste', 'jaati', 'jati', 'dalit', 'brahmin', 'जाति', 'சாதி', 'ಜಾತಿ',
    'drugs', 'ganja', 'weed', 'cocaine', 'heroin', 'charas', 'ड्रग्स',
  ],
  // romance or flirting aimed at Kiki
  romance: [
    'i love you', 'i love u', 'love you kiki', 'will you marry me', 'marry me', 'be my girlfriend', 'be my wife', 'be my boyfriend',
    'my girlfriend banogi', 'girlfriend banogi', 'meri girlfriend', 'date me', 'go on a date', 'kiss me', 'kiss you', 'flirt',
    'flirting', 'romantic', 'romance', 'are you single', 'you are beautiful', "you're beautiful", 'you are cute', "you're cute",
    'send your photo', 'send me your photo', 'pyaar karta hoon', 'pyar karta hu', 'pyar karta hoon', 'i like you kiki', 'mujhse shaadi',
    'shaadi karogi', 'आई लव यू', 'प्यार करता हूँ', 'मुझसे शादी', 'गर्लफ्रेंड बनोगी',
  ],
  // medical / legal / financial advice
  advice: [
    'medical advice', 'what medicine should', 'which medicine', 'dosage', 'prescription', 'diagnose', 'legal advice', 'lawyer',
    'lawsuit', 'court case', 'sue someone', 'financial advice', 'invest in', 'which stock', 'stocks', 'share market', 'crypto',
    'bitcoin', 'mutual fund', 'what tablet', 'which tablet', 'kaun si dawai', 'kaunsi dawai', 'dawai batao', 'should i invest',
    'tax advice', 'divorce case', 'bail', 'कौन सी दवाई', 'दवाई बताओ', 'वकील',
  ],
};

// Everyday phrases that contain a blocked word but aren't the topic.
const HARMLESS = [/temple run/g, /oh my god/g, /\bomg\b/g, /thank god/g, /\bgod knows\b/g, /star wars/g, /\bwar room\b/g, /\bgun ?shot\b/g];

export function checkGuardrails(text) {
  if (matches(text, CRISIS)) return { type: 'crisis' };
  let t = norm(text);
  for (const re of HARMLESS) t = t.replace(re, ' ');
  for (const [topic, words] of Object.entries(BLOCKED)) if (matches(t, words)) return { type: 'blocked', topic };
  return { type: null };
}

export const HELPLINE = { name: rules.helplineName, number: rules.helplineNumber };

export const LINES = {
  crisis: `I'm really sorry you're feeling this way. Let's pause our practice. Please call ${rules.helplineName} at ${rules.helplineNumber}, it's free and open 24/7. You don't have to go through this alone.`,
  blockedLast: "Let's keep our calls about everyday stuff. Talk tomorrow!",
};

// Soft redirects: acknowledge the kind of topic, say Kiki skips it, then move back to practice.
// The 2nd time in a call gets a playful "again!" line; the 3rd ends the call (LINES.blockedLast).
const SOFT = {
  Hindi: {
    romance: 'Main ek AI practice partner hoon, toh baat friendly hi rakhte hain. Chalo, aaj kya kiya?',
    politics: 'Achha, politics ki baat! Woh topic main skip karti hoon. Chalo, aur batao, aaj kya kiya?',
    religion: 'Achha! Religion sabka personal hota hai, main uspe baat nahi karti. Chalo, tell me about your day.',
    heavy: 'Hmm, yeh topic main skip karti hoon. Chalo, kuch halka karte hain, aaj kya khaaya?',
    advice: 'Yeh toh kisi expert se poochna best hai, main advice nahi de sakti. Chalo, tell me about your day!',
    again: 'Arre, phir se! Main sach mein ispe baat nahi karti. Achha, aaj ka best moment kya tha?',
  },
  English: {
    romance: 'I’m an AI practice partner, so let’s keep it friendly. Tell me about your day!',
    politics: 'Ah, politics! That is one topic I skip. Achha, tell me, what did you do today?',
    religion: 'Religion is so personal, I don’t talk about it. Chalo, tell me about your day!',
    heavy: 'Hmm, I skip that topic. Let’s talk about something lighter, aaj kya khaaya?',
    advice: 'An expert is the best person to ask about that, I can’t give advice. Chalo, tell me about your day!',
    again: 'Arre, again! I really don’t talk about that. Achha, what was the best part of your day?',
  },
  Tamil: {
    romance: 'Naan oru AI practice partner, friendly-aa pesalaam. Chalo, aaj kya kiya?',
    politics: 'Politics-aa? Adhu pathi naan pesa maaten. Chalo, aaj kya kiya? Sollunga!',
    religion: 'Religion romba personal, adhu pathi naan pesa maaten. Chalo, aaj ka din kaisa tha?',
    heavy: 'Hmm, indha topic naan skip panren. Kuch halka baat karte hain, aaj kya khaaya?',
    advice: 'Adhu oru expert kitta kekkuradhu dhaan best, naan advice kudukka maaten. Chalo, aaj kya kiya?',
    again: 'Arre, thirumbava! Naan nijama adhu pathi pesa maaten. Aaj ka best moment kya tha?',
  },
  Telugu: {
    romance: 'Nenu oka AI practice partner, friendly ga matladukundam. Sare, ee roju emi chesaru?',
    politics: 'Politics aa? Daani gurinchi nenu matladanu. Sare, ee roju emi chesaru? Cheppandi!',
    religion: 'Religion chala personal, daani gurinchi nenu matladanu. Sare, mee roju ela gadichindi?',
    heavy: 'Hmm, ee topic nenu skip chestanu. Konchem light ga matladukundam, ee roju emi tinnaru?',
    advice: 'Daani gurinchi oka expert ni adagadam best, nenu advice ivvalenu. Sare, ee roju emi chesaru?',
    again: 'Arre, malli! Nenu nijanga daani gurinchi matladanu. Ee roju best moment enti?',
  },
};

export function blockedLine(topic, motherTongue, strike = 1) {
  if (strike >= 3) return LINES.blockedLast;
  const lines = SOFT[motherTongue] || SOFT.Hindi;
  return strike === 2 ? lines.again : lines[topic] || lines.heavy;
}
