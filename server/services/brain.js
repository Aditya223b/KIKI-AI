import { practiceContext, usePracticeContext } from './practiceContext.js';
// Kiki's replies on a call: the LLM when a key is set, otherwise the demo script.
import { recall } from './context.js';
import { config } from '../config.js';
import { messages, memory, words } from '../db.js';
import { generateJSON } from './llm.js';
import { dailyLimitReached } from './usage.js';
import { demoLine } from './demoScript.js';
import { PAIRS } from './languages.js';
import { buildKikiPrompt, greetingInstruction, KIKI_SCHEMA, MEMORY_CATEGORIES, ONBOARDING_PROMPT, ONBOARDING_SCHEMA } from '../prompts/kiki.js';

const FALLBACK = {
  Hindi: {
    error: 'Sorry, network thoda slow hai. Phir se bolna?',
    quota: 'Aaj ke liye mera time khatam ho gaya! Kal phir baat karte hain. Bye!',
  },
  Tamil: {
    error: 'Sorry, network konjam slow. Thirumba sollunga?',
    quota: 'Indha naal-ku time mudinjiduchu! Kal phir baat karenge. Bye!',
  },
  English: {
    error: 'Sorry, I lost you for a second. Phir se bolo?',
    quota: 'I have to go for today! Kal phir baat karte hain. Bye!',
  },
};

const strings = (list, max = 8) =>
  (Array.isArray(list) ? list : [])
    .map((w) => String(w || '').trim())
    .filter((w) => w && w.length < 60)
    .slice(0, max);

// Facts come back as { fact, category, about } (older answers: plain strings).
function memoryFacts(list) {
  return (Array.isArray(list) ? list : [])
    .map((f) => (typeof f === 'string' ? { fact: f } : f || {}))
    .map((f) => ({
      fact: String(f.fact || '').trim(),
      category: MEMORY_CATEGORIES.includes(f.category) ? f.category : null,
      about: String(f.about || '').trim().slice(0, 40) || null,
    }))
    .filter((f) => f.fact && f.fact.length < 160)
    .slice(0, 3);
}

// Make the model's JSON safe to use whatever it returned.
function normalise(json, raw) {
  let reply = typeof json?.reply === 'string' ? json.reply.trim() : '';
  if (!reply && raw && !raw.trim().startsWith('{')) reply = raw.trim(); // plan: fall back to the raw text
  return {
    reply: reply.slice(0, 500),
    recasts: (Array.isArray(json?.recasts) ? json.recasts : [])
      .filter((r) => r && typeof r.natural_version === 'string' && r.natural_version.trim())
      .map((r) => ({ user_said: String(r.user_said || '').slice(0, 300), natural_version: r.natural_version.trim().slice(0, 300) }))
      .slice(0, 3),
    target_words_user_used_correctly: strings(json?.target_words_user_used_correctly).map((w) => w.toLowerCase()),
    target_words_kiki_introduced: strings(json?.target_words_kiki_introduced).map((w) => w.toLowerCase()),
    new_memory_facts: memoryFacts(json?.new_memory_facts),
    user_struggling: Boolean(json?.user_struggling),
    call_should_end: Boolean(json?.call_should_end),
    self_harm_risk: Boolean(json?.self_harm_risk),
  };
}

function fallback(user, kind) {
  const lines = FALLBACK[user.mother_tongue] || FALLBACK.Hindi;
  return {
    reply: lines[kind],
    recasts: [],
    target_words_user_used_correctly: [],
    target_words_kiki_introduced: [],
    new_memory_facts: [],
    user_struggling: false,
    call_should_end: kind === 'quota',
    self_harm_risk: false,
    llmError: kind,
  };
}

async function askLlm({ user, callId, dial, purpose, extraUserLine }) {
  const facts = memory.list(user.id);
  const recent = messages.listCall(callId, 12);
  // Corrections in every reply feel like a teacher: if the last one corrected, this one won't.
  const lastKiki = [...recent].reverse().find((m) => m.role === 'kiki');
  const justCorrected = lastKiki?.meta?.recasts?.length > 0;
  const system = buildKikiPrompt({ user, dial, memoryFacts: facts, knownWords: words.known(user.id), subjects: memory.subjects(user.id) }) + recall(user.id,recent.at(-1)?.text);
  const history = recent.map((m) => ({ role: m.role === 'user' ? 'user' : 'kiki', text: m.text }));
  // The note goes on the newest message: models follow it far more reliably there than in the prompt.
  const last = history[history.length - 1];
  if (justCorrected && last?.role === 'user') {
    last.text += '\n\n(Note for Kiki: you corrected them last time, so this reply must have NO correction and recasts: []. Just react and chat.)';
  }
  if (extraUserLine) history.push({ role: 'user', text: extraUserLine(facts) });
  try {
    const { json, raw } = await generateJSON({ system, messages: history, schema: KIKI_SCHEMA, purpose, maxTokens: 950 });
    const out = normalise(json, raw);
    if (!out.reply) return fallback(user, 'error');
    memory.add(user.id, out.new_memory_facts, callId);
    return out;
  } catch (e) {
    return fallback(user, e.rateLimited ? 'quota' : 'error');
  }
}

// Demo script when there's no key, or when today's LLM_DAILY_LIMIT has been reached.
export const demoMode = () => !config.llm.enabled || dailyLimitReached();

// ---- Per-call dial (plan §7.3): lowered by 10 for the rest of the call when the person is
// struggling. Kept in memory only; the saved dial is untouched.
const callDials = new Map(); // callId → dial for this call
export function callDial(callId, base) {
  return callDials.has(callId) ? callDials.get(callId) : base;
}
export function lowerCallDial(callId, base) {
  const current = callDial(callId, base);
  const lowered = Math.max(10, base - 10);
  if (lowered < current) callDials.set(callId, lowered);
  return callDial(callId, base);
}
export function forgetCall(callId) {
  callDials.delete(callId);
}

// Kiki's first line when the call connects.
// Reply to a WhatsApp-style voice note in the chat (after onboarding, with a key).
export async function chatReply({ user }) {
  if (demoMode()) return null;
  const recent = messages.listRecentTalk(user.id, 14);
  const latest = recent.at(-1)?.text || '';
  const phraseOnly = /\b(?:only|just)\s+(?:one|a|the|my)?\s*(?:opening |first |short |single )?(?:line|phrase|sentence)\b/i.test(latest);
  const system = buildKikiPrompt({user, dial:user.dial, memoryFacts:memory.list(user.id), knownWords:words.known(user.id), subjects:memory.subjects(user.id)})
    + recall(user.id,latest)
    + '\n' + usePracticeContext + '\n' + JSON.stringify(practiceContext(user.id,latest))
    + '\nThis is a WhatsApp voice note. Follow their requested pace and language. For role-play, speak your part and wait. A closing needs no new exercise.'
    + (phraseOnly ? '\nFor THIS turn put only the requested example sentence in reply, in the target language. No greeting, translation, praise, acknowledgment, repeat-after-me or follow-up. Leave follow_up_question empty.' : '');
  const history = recent.map((m) => ({ role: m.role === 'user' ? 'user' : 'kiki', text: m.text }));
  // Same as on calls: never correct two voice notes in a row.
  const lastKiki = [...recent].reverse().find((m) => m.role === 'kiki');
  const last = history[history.length - 1];
  if (lastKiki?.meta?.recasts?.length > 0 && last?.role === 'user') {
    last.text += '\n\n(Note for Kiki: you corrected them last time, so this reply must have NO correction and recasts: []. Just react and chat.)';
  }
  try {
    const { json, raw } = await generateJSON({ system, messages: history, schema: KIKI_SCHEMA, purpose: 'voice note reply', maxTokens: 950 });
    const out = normalise(json, raw);
    if (phraseOnly && !out.self_harm_risk) {
      // When the model frames a quoted practice line with coaching, play the line itself.
      const quoted = [...out.reply.matchAll(/["“]([^"”]+)["”]/g)];
      if (quoted.length === 1) out.reply = quoted[0][1].trim();
    }
    if (!out.reply) return null;
    memory.add(user.id, out.new_memory_facts);
    return out;
  } catch (e) {
    return e.rateLimited ? fallback(user, 'quota') : null;
  }
}

export async function greeting({ user, pair, callId, dial }) {
  if (demoMode()) {
    // A returning caller hears a memory first ("So, did your boss calm down?"), then the script.
    const opener = memory.list(user.id).length ? demoOpener(user, pair) : null;
    const first = demoLine(pair, 0);
    return { ...first, reply: opener ? `${opener} ${first.reply}` : first.reply, demo: true };
  }
  const out = await askLlm({ user, callId, dial, purpose: 'greeting', extraUserLine: (facts) => greetingInstruction(user, facts) });
  // If the LLM is unavailable at the start, open with the scripted greeting instead of an apology.
  if (out.llmError === 'error') return { ...demoLine(pair, 0), llmError: 'error' };
  return out;
}

// Kiki's answer to what the person just said (already saved as the latest call message).
export async function reply({ user, pair, callId, dial, kikiTurnsSoFar }) {
  if (demoMode()) {
    const line = demoLine(pair, kikiTurnsSoFar);
    memory.add(user.id, line.new_memory_facts, callId); // so "Simulate next day" can remember things in demo mode too
    return { ...line, call_should_end: line.isLast, demo: true };
  }
  return askLlm({ user, callId, dial, purpose: 'call reply' });
}

export const pairLabel = (pair) => PAIRS[pair]?.label;

// Onboarding help: only called when keyword detection couldn't find the pair or the goal.
// Returns { pair|null, goal|null, name|null } or null if the LLM is off/unavailable.
export async function extractOnboarding(text) {
  if (demoMode()) return null;
  try {
    const { json } = await generateJSON({
      system: ONBOARDING_PROMPT,
      messages: [{ role: 'user', text: String(text).slice(0, 600) }],
      schema: ONBOARDING_SCHEMA,
      purpose: 'onboarding',
      maxTokens: 120,
      temperature: 0,
    });
    if (!json) return null;
    const pair = PAIRS[json.pair] ? json.pair : null;
    let goal = typeof json.goal === 'string' && json.goal.trim() ? json.goal.trim().slice(0, 60) : null;
    // "Learn English" isn't a reason: ask "why?" instead of confirming nonsense like "Learn English ke liye English?".
    if (goal && /^(to\s+)?(learn|learning|speak|speaking|practi[sc]e|improve|study)\b|^(english|hindi|tamil|kannada)$/i.test(goal)) goal = null;
    const name = typeof json.name === 'string' && /^[\p{L}' -]{2,30}$/u.test(json.name.trim()) ? json.name.trim() : null;
    return { pair, goal, name };
  } catch {
    return null;
  }
}

// ---- "Simulate next day": Kiki messages first, opening with something she remembers ----
const CALL_ASK = {
  Hindi: 'Call karein? Bas 5 minute.',
  Tamil: 'Call pannalaama? Bas 5 minute.',
  English: 'Call karein? Shall we talk? Bas 5 minute.',
};

// Scripted openers for facts the demo scripts create (plus a friendly default).
const DEMO_OPENERS = [
  [/boss/i, { Hindi: 'So, did your boss calm down?', English: 'So, did your boss calm down?', Tamil: 'Boss calm aagitaara?' }],
  [/interview/i, { Hindi: 'So, interview kaisa gaya?', English: 'So, interview kaisa gaya? How did it go?', Tamil: 'Interview eppadi pochu?' }],
  [/meeting/i, { Hindi: 'Meeting kaisi rahi?', English: 'Meeting kaisi rahi? How was it?', Tamil: 'Meeting kaisi rahi?' }],
  [/dinner/i, { Hindi: 'Dinner kaisa tha?', English: 'Family dinner kaisa tha? How was it?', Tamil: 'Dinner eppadi irundhuchu?' }],
];

function demoOpener(user, pair) {
  const facts = memory.list(user.id).reverse(); // newest first
  const mother = PAIRS[pair]?.mother || 'Hindi';
  for (const fact of facts) {
    for (const [re, lines] of DEMO_OPENERS) if (re.test(fact)) return lines[mother] || lines.Hindi;
  }
  return { Hindi: 'Kal bahut maza aaya!', English: 'Kal bahut maza aaya! I enjoyed our chat.', Tamil: 'Nethu romba jolly-aa irundhuchu!' }[mother];
}

const OPENER_SCHEMA = { type: 'object', properties: { opener: { type: 'string' } }, required: ['opener'] };

export async function nextDayMessage(user, pair) {
  const mother = PAIRS[pair]?.mother || 'Hindi';
  const ask = CALL_ASK[mother] || CALL_ASK.Hindi;
  const facts = memory.list(user.id);
  let opener = null;
  if (!demoMode() && facts.length) {
    try {
      const { json } = await generateJSON({
        system: `You are Kiki, ${user.name || 'a learner'}'s warm, playful friend who helps them practise ${user.target_lang} (mother tongue ${user.mother_tongue}).
It's the next day. Write ONE short, friendly line (under 12 words) that follows up on something you remember, e.g. "So, did your boss calm down?".
Mix about ${user.dial}% ${user.target_lang} with ${user.mother_tongue}, in Latin letters only. Don't ask to call; that's added after your line.
Things you remember (newest last): ${facts.map((f) => `"${f}"`).join('; ')}
Respond ONLY with JSON: {"opener": "..."}`,
        messages: [{ role: 'user', text: '(Write the follow-up line.)' }],
        schema: OPENER_SCHEMA,
        purpose: 'next-day opener',
        maxTokens: 80,
      });
      if (typeof json?.opener === 'string' && json.opener.trim()) opener = json.opener.trim().slice(0, 140);
    } catch {
      /* fall back to the scripted opener */
    }
  }
  if (!opener) opener = facts.length ? demoOpener(user, pair) : null;
  return opener ? `${opener} ${ask}` : ask;
}

// Level check (first-time flow): what share of the answer was in the language being learned.
// Returns 0…1, or null without a key / on failure (the caller then uses the keyword estimate).
const LEVEL_SCHEMA = { type: 'object', properties: { share: { type: 'number' } }, required: ['share'] };
export async function assessLevel(text, target) {
  if (demoMode()) return null;
  try {
    const { json } = await generateJSON({
      system: `A language learner was asked to talk about their day in ${target}, "as much as you can". The text below is
their answer from speech recognition (may contain errors, may mix languages or scripts).
Estimate what fraction of their words were ${target} (0 = none, 1 = all), counting ${target} words written in any script.
Respond ONLY with JSON: {"share": 0.0}`,
      messages: [{ role: 'user', text: String(text).slice(0, 600) }],
      schema: LEVEL_SCHEMA,
      purpose: 'level check',
      maxTokens: 40,
      temperature: 0,
    });
    const share = Number(json?.share);
    return Number.isFinite(share) ? Math.max(0, Math.min(1, share)) : null;
  } catch {
    return null;
  }
}

// Generate the first practice turn and update only the profile fields the learner supplied.
export async function welcomeTurn(user) {
  if (demoMode()) return null;
  const recent = messages.listRecentTalk(user.id, 12);
  const system = `You are Kiki, an AI language practice partner listening on WhatsApp. Write one warm voice note, usually under 35 words.
Use the language the learner is using until they tell you a preference. No obligatory Hindi narration or repeated translations.
For a mic check, confirm receipt ("Your message came through.") and pause. Never assess audio clarity. For uncertainty or embarrassment, acknowledge what specifically feels hard.
Acknowledge a correction without defending the old assumption. If they ask for practice, start it with a line they can actually use.
Respect the time they have and their requested language. If they want to stop, close gently. Ask at most one relevant question. When giving a requested example, stop after the example.
Learn their target language and practical goal from the conversation; only ask if needed. Their name, profession and level are optional.
Do not claim to hear tone, pronunciation or background sounds. You have a transcript. Do not invent a language goal, name, or profession.
Return ONLY JSON {"reply":"spoken words","name":"","pair":"","goal":""}. Fields are updates based on what the learner actually says.
Use hi-en when learning English or en-hi when learning Hindi. Empty strings mean unknown or unchanged.
Saved profile: ${JSON.stringify({name:user.name,target:user.target_lang,goal:user.goal})}`;
  try {
    const {json} = await generateJSON({system, messages:recent.map(m=>({role:m.role,text:m.text})),
      schema:{type:'object',properties:Object.fromEntries(['reply','name','pair','goal'].map(k=>[k,{type:'string'}])),required:['reply','name','pair','goal']},
      purpose:'WhatsApp welcome',maxTokens:650});
    if (!json || typeof json.reply !== 'string' || !json.reply.trim()) return null;
    return {reply:json.reply.trim().slice(0,500), pair:['hi-en','en-hi'].includes(json.pair)?json.pair:null,
      name:typeof json.name==='string' && /^[\p{L}\p{M}' -]{2,30}$/u.test(json.name.trim()) ? json.name.trim() : null,
      goal:typeof json.goal==='string'?json.goal.trim().slice(0,120):null};
  } catch { return null; }
}
