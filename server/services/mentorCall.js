import { practiceContext } from './practiceContext.js';
// The call owns its clock, current exercise and the receipts for processed turns.
import { db, calls, messages, words } from '../db.js';
import {finishCall} from './finishCall.js';
import {allowance,reserve,bankLimits} from './minutesBank.js';
import { keywordGoal } from './goalInputs.js';
import { rules } from './policy.js';
import { logSafety } from './safety.js';
import { config } from '../config.js';
import { generateJSON } from './llm.js';
import { checkGuardrails, blockedLine, LINES, HELPLINE } from './guardrails.js';
import { localLine, callLines } from './mentorI18n.js';
import { journeyTarget } from './journeyCard.js';
import { coachReply, dailyFocus } from './conversationCoach.js';
import { dailyLimitReached } from './usage.js';
import { casualFollowup } from './firstCallVoice.js';
import { readCallProfile, onboardingPrompt, onboardingAnswer, saveCallProfile } from './callOnboarding.js';
import { memoryContext } from './learnerMemory.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS mentor_calls (
    call_id INTEGER PRIMARY KEY REFERENCES calls(id), seconds INTEGER NOT NULL,
    state TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS mentor_turns (
    call_id INTEGER NOT NULL REFERENCES calls(id), request_id TEXT NOT NULL,
    response TEXT NOT NULL, PRIMARY KEY(call_id,request_id)
  );
`);
// last_seen: the last turn or heartbeat from the browser. A call with no sign of life for
// policies.json's callIdleCloseSeconds is closed at that moment (services/callWatch.js).
if (!db.prepare('PRAGMA table_info(mentor_calls)').all().some((c) => c.name === 'last_seen'))
  db.exec('ALTER TABLE mentor_calls ADD COLUMN last_seen INTEGER');
export const touchCall = (callId, now = Date.now()) =>
  db.prepare('UPDATE mentor_calls SET last_seen=? WHERE call_id=?').run(now, callId);

const missions = {
  job: [
    'Interview introduction',
    'What do you do at work?',
    'आप अपने काम में क्या करते हैं?',
    'Interview rehearsal',
    'Imagine your interviewer is here. What responsibility would you tell them about?',
    'मान लीजिए इंटरव्यू शुरू हो गया। अपनी किस ज़िम्मेदारी के बारे में बताएँगे?',
  ],
  study: [
    'IELTS speaking practice',
    'What subject do you enjoy studying?',
    'आपको कौन सा विषय पढ़ना पसंद है?',
    'Speaking exam rehearsal',
    'Describe something you learned recently.',
    'हाल में आपने क्या सीखा?',
  ],
  abroad: [
    'Settling in',
    'What would you ask a landlord about a room?',
    'कमरा लेने से पहले मकान मालिक से क्या पूछेंगे?',
    'At the airport',
    'What help would you ask for at the airport?',
    'हवाई अड्डे पर आपको किस चीज़ में मदद चाहिए?',
  ],
  personal: [
    'Everyday conversation',
    'Tell me one thing you did today.',
    'आज आपने क्या किया?',
    'Meeting someone new',
    'What would you tell a new friend about your day?',
    'किसी नए दोस्त को अपने दिन के बारे में क्या बताएँगे?',
  ],
};
const examples = {
  job: ['I work in a shop.', 'shop', 'school'],
  study: ['I study history.', 'history', 'science'],
  abroad: ['I need a room.', 'room', 'taxi'],
  personal: ['I went to the market.', 'market', 'park'],
};
// English, Hindi, Tamil or Telugu; other comfort languages hear Hindi then English.
const line = (u, en, hi, dynamic) =>
  u.comfort_language === 'English'
    ? en
    : u.comfort_language === 'Hindi'
      ? hi
      : localLine(u.comfort_language, en, dynamic) || hi + ' ' + en;
export function missionFor(user, now = Date.now()) {
  const category = Object.hasOwn(missions, user.goal_category)
    ? user.goal_category
    : 'personal';
  const days =
    (Date.parse(user.deadline_date) -
      Date.parse(new Date(now).toISOString().slice(0, 10))) /
    86400000;
  const offset = days >= 0 && days <= 3 ? 3 : 0;
  const entries = missions[category];
  // A learning phrase the learner hasn't used for longest comes back for review.
  const review = user.id
    ? memoryContext(user.id).find((item) => item.type === 'phrase')?.text || null
    : null;
  return {
    category,
    title: entries[offset],
    prompt: line(user, entries[offset + 1], entries[offset + 2]),
    review,
  };
}
// "Last time you told me about Meena — how is it going?", else the last recap phrase.
function openerReminder(user, previous, mission) {
  const fact = memoryContext(user.id).find(
    (item) => item.type === 'fact' && item.about && ['people', 'plans', 'work_study', 'hobbies'].includes(item.category),
  );
  const parts = [];
  if (fact)
    parts.push(line(user, `Last time you told me about ${fact.about} — how is it going?`, `पिछली बार आपने ${fact.about} के बारे में बताया था — क्या हाल है?`));
  if (mission.review)
    parts.push(line(user, `Today, try to use “${mission.review}”.`, `आज “${mission.review}” बोलकर देखिए।`));
  if (!parts.length) {
    const previousRecap = previous && db.prepare('SELECT phrases_json FROM recaps WHERE call_id=?').get(previous.id);
    const phrase = previousRecap && JSON.parse(previousRecap.phrases_json)?.phrases?.[0];
    if (phrase) parts.push(line(user,'Last time you practised “'+phrase+'”.','पिछली बार आपने “'+phrase+'” का अभ्यास किया था।'));
  }
  return parts.length ? parts.join(' ') + ' ' : '';
}
const normalize = (s) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
const rowFor = (id) =>
  db.prepare('SELECT * FROM mentor_calls WHERE call_id=?').get(id);
const receipt = (id, key) =>
  key &&
  db
    .prepare(
      'SELECT response FROM mentor_turns WHERE call_id=? AND request_id=?',
    )
    .get(id, key);
export const startExercise = db.transaction((user) => {
  const previous = db
    .prepare(
      'SELECT c.* FROM calls c JOIN mentor_calls m ON m.call_id=c.id WHERE c.user_id=? ORDER BY c.id DESC LIMIT 1',
    )
    .get(user.id);
  let call = previous;
  let row = call && rowFor(call.id);
  if (
    !call ||
    call.ended_at ||
    Date.now() >= Date.parse(call.started_at) + row.seconds * 1000
  ) {
    if (call && !call.ended_at) finishCall(user,call);
    const now=Date.now();
    const limits=allowance(user,now);
    if (limits.reason) return {blocked:limits};
    calls.closeOpen(user.id);
    call = calls.create(user.id);
    // The first call is capped at the trial's minutes per call (pricing.json), like the invite says.
    const seconds=previous ? limits.maxSeconds : Math.min(bankLimits().trialMinutes*60,limits.maxSeconds);
    reserve(user.id,call.id,seconds,now);
    const timeEn=seconds%60===0 ? (seconds/60)+' minutes' : Math.floor(seconds/60)+' min '+seconds%60+' sec';
    const timeHi=seconds%60===0 ? (seconds/60)+' मिनट' : Math.floor(seconds/60)+' मिनट '+seconds%60+' सेकंड';
    const mission = missionFor(user);
    const reminder = openerReminder(user, previous, mission);
    // Every call opens by saying Kiki is an AI.
    const disclosure = line(user, 'Hi, I’m Kiki, your AI practice partner.', 'नमस्ते, मैं Kiki हूँ, आपकी AI प्रैक्टिस साथी।') + ' ';
    const fromWhatsApp = db.prepare('SELECT 1 FROM wa_journey WHERE learner=?').get(user.id);
    const profile = fromWhatsApp && readCallProfile(user);
    const onboarding = profile && onboardingPrompt(profile,user.comfort_language);
    const text = onboarding ? disclosure + onboarding : disclosure + reminder +
      line(
        user,
        `We have ${timeEn}. You can start in your own language.`,
        `हमारे पास ${timeHi} हैं। अपनी भाषा में बताइए।`,
        callLines.start(callLines.time(seconds)),
      ) +
      ' ' +
      (onboarding || mission.prompt);
    const first = messages.add({
      userId: user.id,
      callId: call.id,
      role: 'kiki',
      kind: 'call',
      text,
    });
    const prior = row && JSON.parse(row.state);
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
    const focus = dailyFocus(mission.category, prior?.focus, day);
    const state = { firstConversation: Boolean(fromWhatsApp && !previous), mission, focus, expression: prior?.expression || null, stage: onboarding ? 'onboarding' : 'think', text, messageId: first.id };
    db.prepare(
      'INSERT INTO mentor_calls(call_id,seconds,state,last_seen) VALUES (?,?,?,?)',
    ).run(call.id, seconds, JSON.stringify(state), now);
    row = rowFor(call.id);
  }
  const state = JSON.parse(row.state);
  touchCall(call.id);
  const warnAt = row.seconds - rules.callWarningSeconds;
  return {
    callId: call.id,
    // At one minute left Kiki says this line; at zero the server ends the call.
    warning: warnAt > 0 ? { atSeconds: warnAt, text: line(user, 'One minute left. Let’s finish this line.', 'एक मिनट बचा है। यह वाक्य पूरा करते हैं।') } : null,
    startedAt: call.started_at,
    elapsedMs: Date.now() - Date.parse(call.started_at),
    maxCallSeconds: row.seconds,
    kiki: { id: state.messageId, text: state.text, recasts: [] },
    exerciseVersion: row.version,
    stage: state.stage,
    suggestion: state.suggestion,
    action: state.action,
  };
});

function validPattern(p) {
  if (
    !Array.isArray(p) ||
    p.length !== 3 ||
    p.some((x) => typeof x !== 'string')
  )
    return false;
  const [sentence, slot, swap] = p;
  return (
    /^[a-z][a-z '’,-]{3,95}[.!?]?$/i.test(sentence) &&
    [slot, swap].every((x) => /^[a-z]+$/i.test(x)) &&
    slot.toLowerCase() !== swap.toLowerCase() &&
    sentence.split(new RegExp('\\b' + slot + '\\b', 'i')).length === 2 &&
    !checkGuardrails(sentence + ' ' + swap).type
  );
}
async function buildPattern(user, state, text) {
  if (config.llm.enabled) {
    try {
      const { json } = await generateJSON({
        purpose: 'mentor-pattern',
        temperature: 0,
        maxTokens: 120,
        system:
          'Translate the latest learner idea faithfully into a short natural English practice sentence. Keep the learner\'s own topic and words; the mission is only background and must never replace what they said. If they ask for something (for example "write my essay"), the sentence is them saying that same request politely. A correction overrides previous details. Return JSON {"sentence":"...","slot":"...","swap":"..."} where slot is one word in sentence and swap is a different grammatical replacement. If unclear return {}. Never invent personal details. Never write romantic, medical, legal or financial advice content; return {} instead.',
        messages: [
          {
            role: 'user',
            text: JSON.stringify({
              mission: state.mission.title,
              previous: state.pattern?.[0],
              learner: text,
            }),
          },
        ],
      });
      const candidate = [json?.sentence, json?.slot, json?.swap];
      if (validPattern(candidate)) return { pattern: candidate };
    } catch {
      /* use the same offline lesson if the service times out */
    }
  }
  const current = text
    .split(/\bactually\b|असल में/i)
    .at(-1)
    .trim();
  if (
    /father|पापा|पिता|papa/i.test(current) &&
    /shop|दुकान|dukaan/i.test(current) &&
    /help|मदद|madad/i.test(current) &&
    !/don.t help|नहीं|nahi/i.test(current)
  )
    return { pattern: ["I help in my father's shop.", 'shop', 'office'] };
  if (
    /दुकान.*चलात|dukaan.*chala|dukan.*chala/i.test(current) &&
    !/नहीं|nahi/i.test(current)
  )
    return { pattern: ['I manage a shop.', 'shop', 'bank'] };
  if (
    /(बाज़ार|बाजार|market|bazaar).*(गया|गई|gaya|gayi)/i.test(current) &&
    !/नहीं|nahi/i.test(current)
  )
    return { pattern: ['I went to the market.', 'market', 'park'] };
  const slots = {
    shop: 'bank',
    office: 'agency',
    history: 'science',
    market: 'park',
    room: 'taxi',
    school: 'college',
  };
  for (const [slot, swap] of Object.entries(slots)) {
    if (
      /^I (?:manage|work in|help in|study|went to|need)\b/i.test(current) &&
      validPattern([current, slot, swap])
    )
      return { pattern: [current, slot, swap] };
  }
  return { pattern: examples[state.mission.category], example: true };
}

export async function exerciseTurn(user, call, input) {
  const row = rowFor(call.id);
  if (!row) return null;
  const key =
    typeof input.requestId === 'string' && input.requestId.slice(0, 100);
  const cached = receipt(call.id, key);
  if (cached) return JSON.parse(cached.response);
  touchCall(call.id);
  const state = JSON.parse(row.state);
  const spoken = String(input.text || '')
    .trim()
    .slice(0, 1500);
  const tell = (en, hi, dynamic) => line(user, en, hi, dynamic);
  const expired = () =>
    Date.now() >= Date.parse(call.started_at) + row.seconds * 1000;
  const terminal = () => ({
    text: tell(
      'Our time is up. Thanks for practising with me!',
      'आज का समय पूरा हुआ। फिर बात करेंगे!',
    ),
    action: 'end_call',
    unlocked: [],
    recasts: [],
  });
  if (expired() || call.ended_at) return terminal();
  const snapshot = (r) => {
    const s = JSON.parse(r.state);
    return {
      text: s.text,
      kikiMessageId: s.messageId,
      stage: s.stage,
      exerciseVersion: r.version, maxCallSeconds:r.seconds,
      recasts: [],
      unlocked: [],
      suggestion: s.suggestion,
      action: s.action,
      helpline: s.action === 'show_helpline' ? HELPLINE : undefined,
    };
  };
  if (
    Number.isInteger(input.exerciseVersion) &&
    input.exerciseVersion !== row.version
  )
    return snapshot(row);
  const guard = checkGuardrails(spoken);
  let meta = {},
    extra = {},
    credit = null;
  const wasStage = state.stage;
  let crisis = false, profileUpdate = null;
  if (state.action || guard.type === 'crisis') {
    if (state.action !== 'end_call') {
      // Practice stops: a caring line and the helpline, the call ends, and its minutes are free.
      crisis = guard.type === 'crisis';
      state.text = LINES.crisis;
      state.action = 'show_helpline';
      meta.special = 'crisis';
      extra.helpline = HELPLINE;
      extra.ended = true;
    }
  } else if (guard.type === 'blocked') {
    state.strikes = (state.strikes || 0) + 1;
    state.text = blockedLine(guard.topic, user.mother_tongue, state.strikes);
    meta.special = 'blocked';
    if (state.strikes >= 3) state.action = 'end_call';
  } else if (
    input.noise ||
    !spoken ||
    (typeof input.sttConfidence === 'number'
      ? state.stage !== 'onboarding' && input.sttConfidence < config.behaviour.sttMinConfidence
      : (!state.firstConversation && state.stage !== 'onboarding' && normalize(spoken).split(' ').length < 2))
  ) {
    state.text = spoken
      ? tell(
          `Did you mean “${spoken.slice(0, 100)}”? Please say the sentence again.`,
          `क्या आपने “${spoken.slice(0, 100)}” कहा? एक बार फिर कहिए।`,
          callLines.didYouMean(spoken.slice(0, 100)),
        )
      : tell(
          'I missed that. Could you say it again?',
          'सुनाई नहीं दिया। फिर से कहेंगे?',
        );
    meta.special = 'noise';
    extra.noise = true;
    // Empty or unclear speech twice in a row: the line may be noisy, so offer typing.
    state.misses = (state.misses || 0) + 1;
    if (state.misses >= rules.sttMissesBeforeTyping) {
      state.text = tell(
        'The line may be noisy. You can type your answer in the box below instead.',
        'लाइन में शायद शोर है। आप नीचे बॉक्स में अपना जवाब लिख भी सकते हैं।',
      );
      extra.action = 'offer_typing';
    }
  } else if (
    /can you hear me|am i audible|आवाज़ आ रही|सुन पा रहे/i.test(spoken)
  ) {
    state.text =
      tell('Yes, I can hear you.', 'हाँ, आपकी आवाज़ आ रही है।') +
      ' ' +
      (state.suggestion || state.mission.prompt);
  } else if (/are you (?:a )?human|are you real|क्या आप इंसान/i.test(spoken)) {
    state.text =
      tell(
        'I’m Kiki, your AI practice companion.',
        'मैं किकी हूँ, आपकी एआई साथी।',
      ) +
      ' ' +
      (state.suggestion || state.mission.prompt);
  } else if (/^(?:(?:hi|hey|hello)\s*)?(?:kiki\s*)?how are you(?: doing| feeling)?(?: today)?(?: kiki)?$/.test(spoken.toLowerCase().replace(/[^a-z ]/g,' ').replace(/\s+/g,' ').trim())) {
    state.text = tell('I’m good, thanks for asking! How are you doing?', 'मैं अच्छी हूँ! आप कैसे हैं?');
  } else if (state.stage === 'onboarding') {
    const history=messages.listCall(call.id,8).map(({role,text})=>({role,text}));
    profileUpdate = await onboardingAnswer(user,readCallProfile(user),spoken,config.llm.enabled && !dailyLimitReached(),history,undefined,state.pendingField);
    state.pendingField=profileUpdate.asks || null;
    state.text = profileUpdate.text;
    if(profileUpdate.evidence && !input.typed) {
      state.focus.evidence=profileUpdate.evidence;
      meta.coaching={aim:state.focus.aim,evidence:profileUpdate.evidence};
    }
    if(!profileUpdate.next) {
      const updated={...user,goal_category:profileUpdate.profile.goal==='skipped' ? 'personal' : keywordGoal(profileUpdate.profile.goal),deadline_date:profileUpdate.dated?.deadline_date ?? user.deadline_date};
      state.mission=missionFor(updated);
      state.focus=dailyFocus(state.mission.category,null,new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(Date.now()));
      state.stage='think';
    }
  } else if (config.llm.enabled && !dailyLimitReached()) {
    const focus = state.focus || dailyFocus(state.mission.category, null,
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.parse(call.started_at)));
    const history = messages.listCall(call.id, 10).map(({ role, text }) => ({ role, text }));
    let coached;
    try {
      coached = await coachReply({ interrupted:input.interrupted===true,target:journeyTarget(user,call.id), focus, history, learner: spoken, expression: state.expression, profile: readCallProfile(user), goal: user.goal_text,
        deadline: user.deadline_date, comfort: user.comfort_language, dial: user.dial,
        practiceContext: practiceContext(user.id,spoken) });
    } catch { console.warn('Adaptive call reply unavailable'); }
    state.stage = 'conversation';
    state.suggestion = null;
    state.focus = focus;
    state.text = coached?.reply || tell('I missed part of that. Could you say it another way?',
      'आखिरी बात ठीक से समझ नहीं पाई। दूसरे तरीके से बताएँगे?');
    if (coached?.evidence && !input.typed) state.focus.evidence = coached.evidence;
    if (coached?.reused && !input.typed) {
      credit = coached.reused;
      state.expression = null;
    }
    state.expression ||= coached?.introduced || null;
    if(coached?.journey && !input.typed) meta.journey=coached.journey;
    meta.coaching = { aim: focus.aim, evidence: input.typed ? null : coached?.evidence || null };
  } else if (state.firstConversation && user.comfort_language==='English') {
    const history=messages.listCall(call.id,8);
    state.text=casualFollowup(spoken,history) || (state.text==='What happened next?' ? 'What was that like for you?' : 'What happened next?');
    state.stage='conversation';
  } else if (/oxymoron|palindrome/i.test(spoken) && /mean|backward|backword|reverse|difference|मतलब/i.test(spoken)) {
    state.text = tell('A palindrome reads the same backwards, like “level”. An oxymoron puts opposite ideas together, like “deafening silence”.',
      '“Level” को उल्टा पढ़ें तो भी “level” है। इसे palindrome कहते हैं। Oxymoron में दो उलटे विचार साथ आते हैं, जैसे “deafening silence”।');
  } else if (
    state.stage === 'think' ||
    /^(actually|no[, ]|i mean|i don.t mean|असल में|नहीं[, ])/i.test(spoken)
  ) {
    const built = await buildPattern(user, state, spoken);
    state.pattern = built.pattern;
    state.idea = spoken;
    state.stage = 'say';
    state.suggestion = state.pattern[0];
    state.text =
      (built.example
        ? tell('Let’s try a practice example.', 'एक उदाहरण लेते हैं।')
        : tell('Here’s how you can say that.', 'आप ऐसे कह सकते हैं।')) +
      ' ' +
      state.suggestion +
      ' ' +
      tell('Your turn.', 'अब आप कहिए।');
  } else if (state.stage === 'say' || state.stage === 'swap') {
    const [sentence, slot, swap] = state.pattern;
    const swapped = sentence.replace(
      new RegExp('\\b' + slot + '\\b', 'i'),
      swap,
    );
    const target = state.stage === 'say' ? sentence : swapped;
    if (normalize(spoken) !== normalize(target)) {
      state.text =
        tell('Let’s try that line again.', 'एक बार फिर कोशिश करें।') +
        ' ' +
        target;
      state.suggestion = target;
      // With an explicit reliable score, recast a one-word slip inside the practice line.
      const actual = normalize(spoken).split(' '),
        expected = normalize(target).split(' ');
      if (
        !input.typed &&
        input.sttConfidence >= config.behaviour.sttMinConfidence &&
        actual.length === expected.length &&
        actual.filter((w, i) => w !== expected[i]).length === 1
      ) {
        meta.recasts = [{ user_said: spoken, natural_version: target }];
        extra.recasts = meta.recasts;
      }
    } else if (state.stage === 'say') {
      state.said = spoken;
      state.stage = 'swap';
      state.suggestion = swapped;
      state.text = tell(
        `Yes! Now try the same sentence with “${swap}” in place of “${slot}”.`,
        `बिलकुल! अब “${slot}” की जगह “${swap}” लगाकर कहिए।`,
        callLines.swap(slot, swap),
      );
      if (!input.typed) credit = sentence;
    } else {
      state.swapped = spoken;
      state.stage = 'conversation';
      state.suggestion = null;
      state.text = tell(
        'You changed the sentence yourself. What else would you like to practise saying?',
        'आपने खुद वाक्य बदल दिया! अब और क्या कहना सीखना चाहेंगे?',
      );
    }
  } else {
    const built = await buildPattern(user, state, spoken);
    state.pattern = built.pattern;
    state.idea = spoken;
    state.stage = 'say';
    state.suggestion = built.pattern[0];
    state.text =
      tell('Try this practice line.', 'यह वाक्य बोलकर देखिए।') +
      ' ' +
      state.suggestion;
  }
  if (meta.special !== 'noise') state.misses = 0;
  return db.transaction(() => {
    const replay = receipt(call.id, key);
    if (replay) return JSON.parse(replay.response);
    if (expired() || calls.get(call.id).ended_at) return terminal();
    const latest = rowFor(call.id);
    if (latest.version !== row.version) return snapshot(latest);
    if(profileUpdate) {
      saveCallProfile(user.id,profileUpdate);

    }
    const unlocked = [];
    if (credit && !words.get(user.id, credit)) {
      words.insert(user.id, credit, 'English', 'can_say', 1);
      unlocked.push(credit);
    }
    const log = (role, text, meta) =>
      messages.add({
        userId: user.id,
        callId: call.id,
        role,
        kind: 'call',
        text,
        meta,
      });
    // A crisis turn's words are never stored: only that it happened (safety log, no text).
    if (spoken && !crisis)
      log('user', spoken, { confidence: input.sttConfidence ?? null,typed:!!input.typed,
        interrupted: input.interrupted === true,
        ...Object.fromEntries(['responseMs','speechMs'].filter(k=>!input.typed && Number.isInteger(input[k]) && input[k]>=0 && input[k]<=35000).map(k=>[k,input[k]])) });
    const msg = log('kiki', state.text, {
      ...meta,
      unlocked,
      used: credit ? [credit] : [],
      exercise: {
        stage: state.stage,
        previous: wasStage,
        pattern: state.pattern,
        said: credit,
        swapped:
          wasStage === 'swap' && state.stage === 'conversation' && !input.typed
            ? spoken
            : null,
      },
    });
    state.messageId = msg.id;
    db.prepare(
      'UPDATE mentor_calls SET state=?,version=version+1 WHERE call_id=?',
    ).run(JSON.stringify(state), call.id);
    const result = {
      ...snapshot(rowFor(call.id)),
      ...extra,
      unlocked,
      dial: user.dial,
    };
    if (key)
      db.prepare('INSERT INTO mentor_turns VALUES (?,?,?)').run(
        call.id,
        key,
        JSON.stringify(result),
      );
    if (crisis) {
      logSafety({ userId: user.id, callId: call.id, channel: 'call', kind: 'crisis' });
      finishCall(user, calls.get(call.id), { free: true });
    }
    return result;
  })();
}
