// The mentor journey over WhatsApp: the same five onboarding questions as /mentor
// (answerStep), then signed links to the browser call, plan and checkout.
// Each reply is { text, clip?, speak? }: the worker sends a voice note from the recorded
// clip (or from TTS of `speak`) and then the text line.
import { db, users } from '../db.js';
import { answerStep } from '../routes/mentor.js';
import { allowance } from './minutesBank.js';
import { latestProgress } from './mentorPlan.js';
import { recordSource } from './source.js';
import { checkGuardrails, LINES, HELPLINE } from './guardrails.js';
import { callLink, planLink, payLink } from './callLink.js';

db.exec('CREATE TABLE IF NOT EXISTS wa_learners (learner TEXT PRIMARY KEY REFERENCES users(id), created INTEGER NOT NULL)');

const LANGS = ['Hindi', 'English', 'Tamil', 'Telugu', 'Other'];
const GOALS = ['job', 'personal', 'study', 'abroad'];
const PERIODS = [7, 15, 21, 30];
const SLOTS = [['08:00', 5], ['19:00', 10], ['21:00', 15]];

// [English, Hindi, Tamil, Telugu]
const COPY = {
  intro: [
    'Hi! I’m Kiki, your AI practice companion for speaking English. I’m an AI, not a person. Kiki is for adults 18 and over. Are you 18 or older? Reply YES to start.',
    'नमस्ते! मैं किकी हूँ, अंग्रेज़ी बोलने के अभ्यास के लिए आपकी एआई साथी। मैं इंसान नहीं, एआई हूँ। किकी 18 साल या उससे ज़्यादा उम्र वालों के लिए है। क्या आप 18+ हैं? शुरू करने के लिए YES लिखें।',
  ],
  adultsOnly: [
    'Sorry, Kiki is only for adults 18 and over. Take care!',
    'माफ़ कीजिए, किकी सिर्फ़ 18+ उम्र वालों के लिए है। ध्यान रखिए!',
  ],
  q1: ['Which language feels most comfortable?', 'आप किस भाषा में सहज हैं?'],
  q2: ['What would you like English to help you do?', 'आप अंग्रेज़ी क्यों सुधारना चाहते हैं?', 'ஆங்கிலம் உங்களுக்கு எதற்கு உதவ வேண்டும்?', 'ఇంగ్లీష్ మీకు దేనికి సహాయపడాలి అనుకుంటున్నారు?'],
  q3: ['Is there a date you’re preparing for?', 'क्या आप किसी खास तारीख़ के लिए तैयारी कर रहे हैं?', 'நீங்கள் தயாராகும் ஏதாவது குறிப்பிட்ட தேதி இருக்கிறதா?', 'మీరు సిద్ధమవుతున్న ఏదైనా ప్రత్యేక తేదీ ఉందా?'],
  q4: ['When would you like to practise, and for how long?', 'कितने बजे और कितनी देर अभ्यास करना चाहेंगे?', 'எப்போது, எவ்வளவு நேரம் பயிற்சி செய்ய விரும்புகிறீர்கள்?', 'ఎప్పుడు, ఎంతసేపు ప్రాక్టీస్ చేయాలనుకుంటున్నారు?'],
  q5: ['Tell me one line about your day, in any language.', 'अपने दिन के बारे में किसी भी भाषा में एक लाइन बताइए।', 'உங்கள் நாளைப் பற்றி ஏதாவது ஒரு மொழியில் ஒரு வரி சொல்லுங்கள்.', 'మీ రోజు గురించి ఏ భాషలోనైనా ఒక్క వాక్యం చెప్పండి.'],
  goals: [
    ['Job or interview', 'Family, business or confidence', 'Studies or IELTS', 'Moving abroad'],
    ['नौकरी या इंटरव्यू', 'परिवार, व्यापार या आत्मविश्वास', 'पढ़ाई या IELTS', 'विदेश जाना'],
    ['வேலை அல்லது நேர்காணல்', 'குடும்பம், வியாபாரம் அல்லது தன்னம்பிக்கை', 'படிப்பு அல்லது IELTS', 'வெளிநாடு செல்வது'],
    ['ఉద్యోగం లేదా ఇంటర్వ్యూ', 'కుటుంబం, వ్యాపారం లేదా ఆత్మవిశ్వాసం', 'చదువు లేదా IELTS', 'విదేశాలకు వెళ్లడం'],
  ],
  q3hint: [
    'Send a date (like 2026-12-25 or “in 10 days”). No deadline? Reply 1 = 7 days · 2 = 15 days · 3 = 21 days · 4 = 30 days.',
    'तारीख़ भेजें (जैसे 2026-12-25 या “10 दिन में”)। कोई तारीख़ नहीं? 1 = 7 दिन · 2 = 15 दिन · 3 = 21 दिन · 4 = 30 दिन लिखें।',
    'ஒரு தேதியை அனுப்புங்கள் (உதா. 2026-12-25 அல்லது “10 நாட்கள்”). தேதி இல்லையா? 1 = 7 நாட்கள் · 2 = 15 · 3 = 21 · 4 = 30.',
    'ఒక తేదీ పంపండి (ఉదా. 2026-12-25 లేదా “10 రోజులు”). గడువు లేదా? 1 = 7 రోజులు · 2 = 15 · 3 = 21 · 4 = 30.',
  ],
  q4hint: [
    'Reply 1 = 8:00 am · 5 min, 2 = 7:00 pm · 10 min, 3 = 9:00 pm · 15 min, or say your own time and 5, 10 or 15 minutes.',
    '1 = सुबह 8 बजे · 5 मिनट, 2 = शाम 7 बजे · 10 मिनट, 3 = रात 9 बजे · 15 मिनट, या अपना समय और 5, 10 या 15 मिनट बताइए।',
    '1 = காலை 8 · 5 நிமிடம், 2 = மாலை 7 · 10 நிமிடம், 3 = இரவு 9 · 15 நிமிடம், அல்லது உங்கள் நேரத்தையும் 5, 10 அல்லது 15 நிமிடங்களையும் சொல்லுங்கள்.',
    '1 = ఉదయం 8 · 5 నిమిషాలు, 2 = సాయంత్రం 7 · 10 నిమిషాలు, 3 = రాత్రి 9 · 15 నిమిషాలు, లేదా మీ సమయం మరియు 5, 10 లేదా 15 నిమిషాలు చెప్పండి.',
  ],
  q5hint: [
    'Send a voice note or type one line. Reply SKIP to skip.',
    'वॉइस नोट भेजें या एक लाइन लिखें। छोड़ने के लिए SKIP लिखें।',
    'குரல் செய்தி அனுப்புங்கள் அல்லது ஒரு வரி எழுதுங்கள். தவிர்க்க SKIP என்று அனுப்புங்கள்.',
    'వాయిస్ నోట్ పంపండి లేదా ఒక వాక్యం టైప్ చేయండి. వదిలేయడానికి SKIP పంపండి.',
  ],
  retry: ['Sorry, I didn’t get that.', 'माफ़ कीजिए, समझ नहीं पाई।', 'மன்னிக்கவும், புரியவில்லை.', 'క్షమించండి, అర్థం కాలేదు.'],
  ready: ['Your practice plan is ready!', 'आपकी अभ्यास योजना तैयार है!', 'உங்கள் பயிற்சித் திட்டம் தயார்!', 'మీ ప్రాక్టీస్ ప్లాన్ సిద్ధంగా ఉంది!'],
  outOfMinutes: [
    'You’ve used your practice minutes. Choose a plan to keep practising:',
    'आपके अभ्यास के मिनट पूरे हो गए हैं। अभ्यास जारी रखने के लिए प्लान चुनें:',
    'உங்கள் பயிற்சி நிமிடங்கள் முடிந்துவிட்டன. தொடர ஒரு திட்டத்தைத் தேர்ந்தெடுங்கள்:',
    'మీ ప్రాక్టీస్ నిమిషాలు అయిపోయాయి. కొనసాగించడానికి ఒక ప్లాన్ ఎంచుకోండి:',
  ],
  dailyCap: [
    'That’s today’s practice time. Talk tomorrow!',
    'आज के अभ्यास का समय पूरा हुआ। कल बात करेंगे!',
    'இன்றைய பயிற்சி நேரம் முடிந்தது. நாளை பேசுவோம்!',
    'ఈ రోజు ప్రాక్టీస్ సమయం అయిపోయింది. రేపు మాట్లాడుకుందాం!',
  ],
  plan: ['Your plan:', 'आपकी योजना:', 'உங்கள் திட்டம்:', 'మీ ప్లాన్:'],
  pay: ['Plans and minutes:', 'प्लान और मिनट:', 'திட்டங்கள் மற்றும் நிமிடங்கள்:', 'ప్లాన్‌లు మరియు నిమిషాలు:'],
};

// The learner's language index, and the text in it (Tamil/Telugu and Other add English).
function langIndex(u) {
  return { English: 0, Hindi: 1, Tamil: 2, Telugu: 3 }[u.comfort_language] ?? -1;
}
function t(u, key) {
  const c = COPY[key], i = langIndex(u);
  if (i === 0 || i === 1) return c[i];
  if (i > 1 && c[i]) return c[i] + '\n' + c[0];
  return c[1] + '\n' + c[0];
}
const clipLang = (u) => (u.comfort_language === 'Hindi' ? 'hi' : u.comfort_language === 'English' ? 'en' : 'both');

function question(u, step) {
  if (step === 1) {
    return { clip: '/mentor-voice/1-both.m4a', text: COPY.q1[1] + '\n' + COPY.q1[0] + '\n\n1 हिंदी · 2 English · 3 தமிழ் · 4 తెలుగు · 5 Other' };
  }
  const q = t(u, 'q' + step);
  const i = Math.max(1, langIndex(u));
  const options =
    step === 2 ? COPY.goals[i].map((g, n) => n + 1 + ' ' + g).join('\n')
      : step === 3 ? t(u, 'q3hint')
        : step === 4 ? t(u, 'q4hint')
          : t(u, 'q5hint');
  const local = ['Tamil', 'Telugu'].includes(u.comfort_language);
  // Tamil and Telugu have no recordings: Kiki speaks the question with TTS instead.
  return {
    ...(local ? { speak: COPY['q' + step][langIndex(u)] } : { clip: `/mentor-voice/${step}-${clipLang(u)}.m4a` }),
    text: q + '\n\n' + options,
  };
}

const pick = (text, max) => {
  const m = /^\s*([1-9])\s*[.)]?\s*$/.exec(text);
  return m && Number(m[1]) <= max ? Number(m[1]) - 1 : null;
};

// Turns a WhatsApp reply into the body answerStep() expects for this step.
function bodyFor(step, text, typed) {
  const base = { step, voice: !typed, text };
  if (step === 1) { const n = pick(text, 5); return n === null ? base : { ...base, text: LANGS[n] }; }
  if (step === 2) { const n = pick(text, 4); return n === null ? base : { ...base, choice: GOALS[n], text: COPY.goals[0][n] }; }
  if (step === 3) { const n = pick(text, 4); return n === null ? base : { ...base, noDeadline: true, days: PERIODS[n], text: PERIODS[n] + ' days' }; }
  if (step === 4) { const n = pick(text, 3); return n === null ? base : { ...base, time: SLOTS[n][0], minutes: SLOTS[n][1], text: SLOTS[n][0] + ' · ' + SLOTS[n][1] + ' min' }; }
  if (/^\s*(skip|छोड़ें|छोड़ो|chhodo)\s*[.!]?\s*$/i.test(text)) return { ...base, skip: true, text: '' };
  return base;
}

const crisis = () => ({ text: LINES.crisis + '\n' + HELPLINE.name + ': ' + HELPLINE.number });

// What to send once onboarding is done, or when the learner asks to talk.
export function callOffer(u) {
  const bank = allowance(u);
  const progress = latestProgress(u);
  if (bank.reason === 'daily_cap') return [{ text: t(u, 'dailyCap') }];
  if (bank.reason && progress) return [{ text: t(u, 'outOfMinutes') + '\n' + payLink(u.id, progress.planUrl) }];
  const replies = [{ text: 'Ready? Tap to talk to me 📞 ' + callLink(u.id) }];
  if (progress) replies.push({ text: t(u, 'plan') + ' ' + planLink(u.id, progress.planUrl) });
  return replies;
}

export async function whatsappMessage({ id, text = '', typed = true, code = null }) {
  let u = users.get(id);
  if (!u) { users.create(id); u = users.get(id); }
  db.prepare('INSERT OR IGNORE INTO wa_learners VALUES (?,?)').run(id, Date.now());
  recordSource(id, code || '');
  text = String(text || '').trim().slice(0, 1500);
  if (checkGuardrails(text).type === 'crisis') return { replies: [crisis()] };

  // Step 0: the 18+ and AI disclosure, before the five questions.
  if (!u.mentor_step) {
    if (u.mentor_step === 0 && /^(yes|y|haan|han|ha|हाँ|हां|ஆம்|అవును|i am|18\+?)\b/i.test(text)) {
      db.prepare('UPDATE users SET mentor_step=1,adult_at=? WHERE id=? AND mentor_step=0').run(new Date().toISOString(), id);
      return { replies: [question(users.get(id), 1)] };
    }
    if (u.mentor_step === 0 && /^(no|n|nahi|nahin|नहीं)\b/i.test(text)) return { replies: [{ text: COPY.adultsOnly.join('\n') }] };
    db.prepare('UPDATE users SET mentor_step=0 WHERE id=?').run(id);
    return { replies: [{ speak: COPY.intro[1], text: COPY.intro[0] + '\n\n' + COPY.intro[1] }] };
  }

  const step = u.mentor_step;
  if (step <= 5) {
    // A bare greeting resumes on the current question instead of being taken as the answer.
    if (/^(hi|hello|hey|namaste|नमस्ते)([\s,]+kiki([\s·•:,.\-–—]+[a-z0-9 ]{2,20})?)?[!.\s]*$/i.test(text) || (!text && typed)) return { replies: [question(u, step)] };
    const [status, out] = await answerStep(u, bodyFor(step, text, typed));
    if (status === 422 && out?.crisis) return { replies: [crisis()] };
    if (status !== 200) return { replies: [{ text: t(u, 'retry') }, question(u, step)] };
    const next = users.get(id);
    if (next.mentor_step <= 5) return { replies: [question(next, next.mentor_step)] };
    return { replies: [{ text: t(next, 'ready') }, ...callOffer(next)] };
  }

  // After onboarding: links to the plan and checkout, or the call (the default).
  const progress = latestProgress(u);
  if (progress && /\b(plan|योजना|progress)\b/i.test(text)) return { replies: [{ text: t(u, 'plan') + ' ' + planLink(id, progress.planUrl) }] };
  if (progress && /\b(pay|minutes?|buy|recharge|top ?up|प्लान)\b/i.test(text)) return { replies: [{ text: t(u, 'pay') + ' ' + payLink(id, progress.planUrl) }] };
  return { replies: callOffer(u) };
}
