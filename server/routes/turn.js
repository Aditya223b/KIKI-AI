import { warmFirstClip, replyAudio } from '../services/callAudioWarmup.js';
// POST /api/turn — one conversation turn.
// mode "chat": onboarding by voice, the language/goal chips, and the "Shall I call you now?" offer.
// mode "call": one turn of a live call (demo script for now; the LLM arrives in Phase 4).
import { Router } from 'express';
import { users, messages, calls } from '../db.js';
import * as brain from '../services/brain.js';
import { applyTurnWords } from '../services/words.js';
import { checkGuardrails, blockedLine, LINES as GUARD, HELPLINE } from '../services/guardrails.js';
import { config } from '../config.js';
import { synthesize, ttsEnabled } from '../services/tts.js';
import { PAIRS } from '../services/languages.js';
import {
  detectPair, detectGoal, detectName, goalByKey, goalByLabel,
  isYes, isNo, isCallRequest, say, NOT_HEARD, NOT_UNDERSTOOD,
} from '../services/onboarding.js';
import { onboardingStep, publicUser } from '../services/userView.js';
import { extractName, estimateTargetShare, dialFromShare, parseCallTime, firstRunSay } from '../services/firstRun.js';

import { exerciseTurn } from '../services/mentorCall.js';

const router = Router();
// Express 4 doesn't catch errors from async handlers: pass them to the error middleware.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Start Kiki's natural voice for a line now, so it's ready (or nearly) when the browser asks.
function warmVoice(text) {
  if (text && ttsEnabled()) synthesize(text).catch(() => {});
}

function kikiSays(userId, text, meta = {}) {
  warmVoice(text);
  return messages.add({ userId, role: 'kiki', text, meta: { voice: true, ...meta } });
}

function offerCall(userId, pair) {
  // Older unanswered offers lose their buttons; only the newest one is live.
  const old = messages.pendingOffer(userId);
  if (old) messages.setMeta(old.id, { answered: 'superseded' });
  return kikiSays(userId, say.offer(pair), { offer: 'call', answered: null });
}

function setPair(user, pair) {
  return users.update(user.id, { mother_tongue: PAIRS[pair].mother, target_lang: PAIRS[pair].target });
}

// For the demo Kiki offers two pairs: Hindi → English and English → Hindi. Anyone who wants to
// learn Hindi gets English → Hindi; Kannada isn't offered.
function twoPairs(p) {
  if (p === 'ta-hi') return 'en-hi';
  return p === 'hi-en' || p === 'en-hi' ? p : null;
}

// "My name is…", "myself…", "mera naam…": an answer about their name, not their goal.
const NAME_STATEMENT = /\b(my name|name is|naam|myself|call me|i am|i'm)\b|नाम/i;

// How many times in a row Kiki has just re-asked this question.
function reaskCount(userId, step) {
  let n = 0;
  for (const m of messages.listChat(userId).reverse()) {
    if (m.role !== 'kiki') continue;
    if (m.meta?.reask === step) n++;
    else break;
  }
  return n;
}

const REASK = {
  name: 'Sorry, naam samajh nahi aaya. Aapka naam kya hai? Aap type bhi kar sakte ho.',
};

function goalReask(user, newName) {
  const t = user.target_lang;
  const hi = newName ? `Nice to meet you, ${newName}! ` : 'Sorry, samajh nahi aaya. ';
  const lines = {
    Hindi: `${hi}${t} kyun seekhni hai? Job, travel, ya family?`,
    Tamil: `${newName ? `Nice to meet you, ${newName}! ` : 'Sorry, puriyala. '}${t} yen kathukkanum? Job, travel, illa family?`,
    English: `${newName ? `Nice to meet you, ${newName}! ` : "Sorry, I didn't catch that. "}Why do you want to learn ${t}? Work, travel, or family?`,
  };
  return lines[user.mother_tongue] || lines.Hindi;
}

// First-time flow: name → language → goal → level check → daily call time → "Shall I call you now?"
// After the language/goal answers, ask for what's still missing, or move on to the level check.
function nextOnboardingReplies(user, out, goalPhrase = null) {
  const pair = publicUser(user).pair;
  // The first time they've picked a language, Kiki introduces herself (once).
  const introduce = Boolean(pair) && !messages.listChat(user.id).some((m) => m.meta?.kikiIntro);
  if (introduce) out.push(kikiSays(user.id, firstRunSay.kikiIntro(pair), { kikiIntro: true }));
  if (!pair) {
    users.update(user.id, { onboarding_step: 'language' });
    out.push(kikiSays(user.id, NOT_UNDERSTOOD, { chips: 'language' }));
  } else if (!user.goal) {
    users.update(user.id, { onboarding_step: 'goal' });
    out.push(kikiSays(user.id, introduce ? firstRunSay.askGoalAfterIntro(pair) : say.askGoal(pair), { chips: 'goal' }));
  } else {
    users.update(user.id, { onboarding_step: 'level' });
    const goal = goalByLabel(user.goal) || (goalPhrase ? { phrase: { hi: goalPhrase, ta: goalPhrase, en: goalPhrase.toLowerCase() } } : null);
    out.push(kikiSays(user.id, `${say.confirm(pair, goal)} ${firstRunSay.askLevel(pair)}`, { chips: 'level' }));
  }
}

// Level check answer (or "skip") → starting dial, then ask for the daily call time.
async function finishLevel(user, spoken, out, voiceNotesOnly) {
  const pair = publicUser(user).pair;
  let dial = 20;
  if (spoken !== null) {
    const share = (await brain.assessLevel(spoken, user.target_lang)) ?? estimateTargetShare(spoken, user.target_lang);
    dial = dialFromShare(share);
  }
  // English speakers learning Hindi want to hear Hindi from the start (with English meanings).
  if (user.target_lang === 'Hindi' && user.mother_tongue === 'English') dial = Math.max(dial, 30);
  if (voiceNotesOnly) {
    users.update(user.id, { dial, onboarding_step: 'ready', onboarded: 1 });
    out.push(kikiSays(user.id, firstRunSay.level(pair, dial) + ' Send me a voice note about something you want to practise.'));
    return;
  }
  users.update(user.id, { dial, onboarding_step: 'calltime' });
  out.push(kikiSays(user.id, `${firstRunSay.level(pair, dial)} ${firstRunSay.askTime(pair)}`, { chips: 'calltime' }));
}

// Daily call time (or skip) → onboarding done, offer the first call.
function finishCallTime(user, time, out) {
  const pair = publicUser(user).pair;
  users.update(user.id, { call_time: time || user.call_time || null, onboarding_step: 'ready', onboarded: 1 });
  out.push(kikiSays(user.id, time ? firstRunSay.timeSet(pair, time) : firstRunSay.timeSkip(pair)));
  out.push(offerCall(user.id, pair));
}

function answerOffer(user, offer, answer, out) {
  messages.setMeta(offer.id, { answered: answer });
  const pair = publicUser(user).pair;
  if (answer === 'yes') return 'start_call';
  out.push(kikiSays(user.id, say.notNow(pair)));
  return null;
}

router.post('/', wrap(async (req, res) => {
  const { userId, mode = 'chat', text, sttLang, durationMs, pair, goal, action, messageId, level, callTime, typed } = req.body || {};
  let user = typeof userId === 'string' ? users.get(userId) : null;
  if (!user) return res.status(404).json({ error: 'user_not_found' });
  if (mode === 'call') return callTurn(req, res, user);
  if (mode !== 'chat') return res.status(400).json({ error: 'bad_mode' });

  const voiceNotesOnly = req.body.channel === 'whatsapp';
  const out = [];
  let resultAction = null;

  // ---- Tapped Yes / Not now on a call offer ----
  if (action === 'call_yes' || action === 'call_not_now') {
    const offer = messages.get(Number(messageId));
    if (!offer || offer.user_id !== user.id || offer.meta.offer !== 'call' || offer.meta.answered) {
      return res.status(409).json({ error: 'offer_not_open' });
    }
    const answer = action === 'call_yes' ? 'yes' : 'not_now';
    out.push(messages.add({ userId: user.id, role: 'user', text: answer === 'yes' ? 'Yes' : 'Not now', meta: { voice: false } }));
    resultAction = answerOffer(user, offer, answer, out);
    return res.json({ user: publicUser(users.get(user.id)), messages: out, action: resultAction });
  }

  // ---- Tapped "Skip" on the level check, or a call-time chip ----
  if (level === 'skip' && onboardingStep(user) === 'level') {
    out.push(messages.add({ userId: user.id, role: 'user', text: 'Skip', meta: { voice: false } }));
    await finishLevel(user, null, out, voiceNotesOnly);
    return res.json({ user: publicUser(users.get(user.id)), messages: out });
  }
  if (callTime !== undefined && onboardingStep(user) === 'calltime') {
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(callTime) ? callTime : null;
    const label = { '08:00': 'Morning', '18:30': 'Evening', '21:00': 'Night' }[time] || (time ? time : 'Skip');
    out.push(messages.add({ userId: user.id, role: 'user', text: label, meta: { voice: false } }));
    finishCallTime(user, time, out);
    return res.json({ user: publicUser(users.get(user.id)), messages: out });
  }

  // ---- Tapped a language-pair chip or (no-voice fallback) a goal chip ----
  if (pair || goal) {
    if (pair && !PAIRS[pair]) return res.status(400).json({ error: 'bad_pair' });
    const g = goal ? goalByKey(goal) : null;
    if (goal && !g) return res.status(400).json({ error: 'bad_goal' });
    out.push(messages.add({ userId: user.id, role: 'user', text: pair ? PAIRS[pair].label : g.label, meta: { voice: false } }));
    if (pair) user = setPair(user, pair);
    if (g) user = users.update(user.id, { goal: g.label });
    nextOnboardingReplies(user, out);
    return res.json({ user: publicUser(users.get(user.id)), messages: out });
  }

  // ---- A voice note (already transcribed by the browser) ----
  const spoken = String(text || '').trim();
  out.push(messages.add({
    userId: user.id, role: 'user', text: spoken || '…',
    meta: typed ? { voice: false, typed: true } : { voice: true, durationMs: Number(durationMs) || null },
  }));

  if (spoken.length < 2) {
    out.push(kikiSays(user.id, NOT_HEARD));
    return res.json({ user: publicUser(user), messages: out });
  }

  // Guardrails apply to voice notes too: crisis words at any time, blocked topics once onboarded.
  const guard = checkGuardrails(spoken);
  if (guard.type === 'crisis') {
    out.push(kikiSays(user.id, GUARD.crisis, { special: 'crisis', helpline: HELPLINE }));
    return res.json({ user: publicUser(user), messages: out, action: 'show_helpline', helpline: HELPLINE });
  }
  if (guard.type === 'blocked' && onboardingStep(user) === 'ready') {
    out.push(kikiSays(user.id, blockedLine(guard.topic, user.mother_tongue, 1), { special: 'blocked', topic: guard.topic }));
    return res.json({ user: publicUser(user), messages: out });
  }

  // STT confirms receipt of words, but cannot assess how the microphone sounds.
  if (voiceNotesOnly && /^(?:(?:hi|hey|hello)[,.! ]+)?(?:can you hear me|am i audible|is my (?:mic|microphone) (?:on|working))[?!. ]*$/i.test(spoken)) {
    out.push(kikiSays(user.id, "Your message came through. I’m here."));
    return res.json({user:publicUser(user),messages:out});
  }

  const step = onboardingStep(user);
  if (voiceNotesOnly && step !== 'ready' && guard.type !== 'blocked') {
    const welcome = await brain.welcomeTurn(user);
    if (welcome) {
      if (welcome.pair) user = setPair(user, welcome.pair);
      const goal = welcome.goal || user.goal;
      const ready = Boolean(publicUser(user).pair && goal);
      user = users.update(user.id, { name: welcome.name || user.name, goal,
        onboarding_step: ready ? 'ready' : publicUser(user).pair ? 'goal' : 'language', onboarded: ready ? 1 : 0 });
      out.push(kikiSays(user.id, welcome.reply));
      return res.json({user:publicUser(user),messages:out});
    }
  }
  if (step === 'level') {
    await finishLevel(user, spoken, out, voiceNotesOnly);
    return res.json({ user: publicUser(users.get(user.id)), messages: out });
  }
  if (step === 'calltime') {
    finishCallTime(user, parseCallTime(spoken).time, out);
    return res.json({ user: publicUser(users.get(user.id)), messages: out });
  }
  if (step !== 'ready') {
    // Every answer is checked: if Kiki didn't understand, she asks again in one short line
    // (at most twice per question, then moves on), instead of saving the wrong thing.
    const reasks = reaskCount(user.id, step);
    const hadName = Boolean(user.name);
    const localName = !user.name ? extractName(spoken) : null;
    const saysName = NAME_STATEMENT.test(spoken);
    if (localName && (step === 'name' || saysName)) user = users.update(user.id, { name: localName });

    // With an AI key, the AI reads longer answers first (it understands "sell to foreign customers"
    // isn't "moving abroad"); keyword detection fills any gaps and is all there is without a key.
    const longAnswer = spoken.split(/\s+/).length >= 4;
    const ai = step !== 'name' || longAnswer ? await brain.extractOnboarding(spoken) : null;
    if (!user.name && ai?.name && (step === 'name' || longAnswer)) user = users.update(user.id, { name: ai.name });
    const newName = !hadName && user.name ? user.name : null;

    let goalPhrase = null;
    if (!publicUser(user).pair) {
      const p = twoPairs(ai?.pair || detectPair(spoken, sttLang));
      if (p) user = setPair(user, p);
    }
    if (!user.goal && publicUser(user).pair) {
      if (ai?.goal) {
        user = users.update(user.id, { goal: ai.goal });
        goalPhrase = ai.goal;
      } else {
        const g = detectGoal(spoken);
        if (g) user = users.update(user.id, { goal: g.label });
      }
    }
    const pairNow = publicUser(user).pair;

    if (step === 'name' && !pairNow) {
      if (!user.name && reasks < 2) {
        out.push(kikiSays(user.id, REASK.name, { reask: 'name' }));
      } else {
        users.update(user.id, { onboarding_step: 'language' });
        out.push(kikiSays(user.id, firstRunSay.afterName(user.name), { chips: 'language' }));
      }
    } else if (step === 'language' && !pairNow && newName) {
      // They told us their name instead of the language: greet them, then ask again.
      out.push(kikiSays(user.id, firstRunSay.afterName(user.name), { chips: 'language' }));
    } else if (step === 'goal' && !user.goal) {
      const reason = !ai && !saysName && spoken.split(/\s+/).length >= 3; // no AI to ask: keep a sentence that might be a reason
      if (reason || reasks >= 2) {
        user = users.update(user.id, { goal: reason || spoken.split(/\s+/).length >= 3 ? spoken.slice(0, 120) : 'Everyday conversation' });
        nextOnboardingReplies(user, out);
      } else {
        out.push(kikiSays(user.id, goalReask(user, newName), { reask: 'goal', chips: 'goal' }));
      }
    } else {
      nextOnboardingReplies(user, out, goalPhrase);
    }
    return res.json({ user: publicUser(users.get(user.id)), messages: out });
  }

  // ---- Onboarded: answer an open offer by voice ("haan" / "abhi nahi"), or offer a call ----
  const p = publicUser(user).pair;
  const offer = messages.pendingOffer(user.id);
  if (offer && (isYes(spoken) || isNo(spoken))) {
    resultAction = answerOffer(user, offer, isYes(spoken) ? 'yes' : 'not_now', out);
  } else if (voiceNotesOnly && isCallRequest(spoken)) {
    out.push(kikiSays(user.id, "We can practise here with voice notes. What would you like to say?"));
  } else if (isCallRequest(spoken)) {
    out.push(offerCall(user.id, p));
  } else {
    // With an AI key Kiki answers the voice note; without one she suggests a call.
    const ai = await brain.chatReply({ user });
    if (ai?.self_harm_risk) {
      out.push(kikiSays(user.id, GUARD.crisis, { special: 'crisis', helpline: HELPLINE, by: 'llm' }));
      return res.json({ user: publicUser(users.get(user.id)), messages: out, action: 'show_helpline', helpline: HELPLINE });
    }
    if (ai) {
      const w = applyTurnWords(user.id, user.target_lang, ai.target_words_user_used_correctly, ai.target_words_kiki_introduced);
      out.push(kikiSays(user.id, ai.reply, { recasts: ai.recasts, unlocked: w.unlocked }));
    } else if (voiceNotesOnly) {
      out.push(kikiSays(user.id, "I'm having trouble generating a reply right now. Try another voice note in a moment."));
    } else {
      out.push(kikiSays(user.id, say.letsCall(p)));
      out.push(offerCall(user.id, p));
    }
  }
  res.json({ user: publicUser(users.get(user.id)), messages: out, action: resultAction });
}));

// ---- One turn of a call ----
// Fixed lines for noise / mishearing (plan §7.2 step 2).
// The mic switches language after a miss, so Kiki invites them to use whichever is easier.
const NOISE = {
  Hindi: {
    retry: 'Sorry, theek se samajh nahi aaya. Ek baar phir bolna? Hindi ya English, jo aasaan lage.',
    switch: 'Awaaz saaf nahi aa rahi. Chalo, voice note bhej do, main sun lungi.',
  },
  Tamil: {
    retry: 'Sorry, sariya puriyala. Innoru dhadava sollunga? Tamil-la kooda sollalam.',
    switch: 'Sound clear-a illa. Voice note anuppunga, naan kekkaren.',
  },
  English: {
    retry: "Sorry, I didn't quite catch that. Say it once more? English or Hindi, whatever's easier.",
    switch: "I can't hear you clearly. Send me a voice note instead, I'll listen.",
  },
};
// Kiki messages that don't move the demo script forward.
const SPECIAL = new Set(['noise', 'blocked', 'crisis', 'prompt']);

async function callTurn(req, res, user) {
  const { callId, text, sttConfidence, noise, prompted } = req.body || {};
  const call = calls.get(Number(callId));
  if (!call || call.user_id !== user.id) return res.status(404).json({ error: 'call_not_found' });
  if (user.mentor_step === 6) {
    const result = await exerciseTurn(user, call, req.body);
    if (result) {
      if(!result.action){
        const job=warmFirstClip(result.text);
        if(req.body.includeAudio===true) {
          const audio=await replyAudio(job);
          if(audio) return res.json({...result,firstAudio:audio});
        }
      }
      return res.json(result);
    }
  }
  if (call.ended_at) return res.status(409).json({ error: 'call_ended' });
  const pair = publicUser(user).pair;
  const dial = brain.callDial(call.id, user.dial);
  const transcript = String(text || '').trim();
  const confidence = typeof sttConfidence === 'number' ? sttConfidence : null;
  const history = () => messages.listCall(call.id, 1000);
  const say = (reply, meta = {}) =>
    messages.add({ userId: user.id, callId: call.id, role: 'kiki', text: reply, kind: 'call', meta: { recasts: [], ...meta } });
  const respond = (kiki, extra = {}) =>
    res.json({ text: kiki.text, transcript, recasts: kiki.meta.recasts || [], kikiMessageId: kiki.id, action: null, unlocked: [], dial, suggestion: null, ...extra });

  // After a crisis message the call stays paused: no further discussion, only the helpline.
  if (history().some((m) => m.role === 'kiki' && m.meta?.special === 'crisis')) {
    const kiki = say(GUARD.crisis, { special: 'crisis' });
    return respond(kiki, { action: 'show_helpline', pause: true, helpline: HELPLINE });
  }

  // A silence prompt Kiki spoke on the call screen ("take your time", an easier question):
  // save it first so the conversation history is complete.
  if (typeof prompted === 'string' && prompted.trim()) say(prompted.trim().slice(0, 300), { special: 'prompt' });

  // ---- 1. Noise / mishearing check ----
  // A low-confidence sentence of 3+ words still goes to the AI: it can work out misheard words
  // (often it's just the other language), which beats asking again.
  const words = transcript.split(/\s+/).filter(Boolean).length;
  const lowConfidence = confidence !== null && confidence < config.behaviour.sttMinConfidence;
  if (noise || transcript.length < 2 || (lowConfidence && words < 3)) {
    calls.addNoiseFailure(call.id);
    const lastKiki = [...history()].reverse().find((m) => m.role === 'kiki');
    const second = lastKiki?.meta?.special === 'noise';
    const lines = NOISE[user.mother_tongue] || NOISE.Hindi;
    const kiki = say(second ? lines.switch : lines.retry, { special: 'noise', heard: transcript || null, confidence });
    return respond(kiki, { action: second ? 'switch_to_voice_note' : null, noise: true });
  }

  messages.add({ userId: user.id, callId: call.id, role: 'user', text: transcript, kind: 'call', meta: { confidence } });

  // ---- 2. Guardrails, before the LLM ----
  const guard = checkGuardrails(transcript);
  if (guard.type === 'crisis') {
    const kiki = say(GUARD.crisis, { special: 'crisis' });
    return respond(kiki, { action: 'show_helpline', pause: true, helpline: HELPLINE });
  }
  if (guard.type === 'blocked') {
    const strikes = history().filter((m) => m.role === 'kiki' && m.meta?.special === 'blocked').length + 1;
    const kiki = say(blockedLine(guard.topic, user.mother_tongue, strikes), { special: 'blocked', topic: guard.topic });
    return respond(kiki, { action: strikes >= 3 ? 'end_call' : null, strikes });
  }

  // ---- 3. LLM reply (or the next demo-script line when no key is set) ----
  const scriptedSoFar = history().filter((m) => m.role === 'kiki' && !SPECIAL.has(m.meta?.special)).length;
  const out = await brain.reply({ user, pair, callId: call.id, dial, kikiTurnsSoFar: scriptedSoFar });
  // Second safety net: the AI noticed self-harm risk the keywords missed (garbled speech, indirect words).
  if (out.self_harm_risk) {
    const kiki = say(GUARD.crisis, { special: 'crisis', by: 'llm' });
    return respond(kiki, { action: 'show_helpline', pause: true, helpline: HELPLINE });
  }
  // Word map: introduced → "understands"; used correctly 3 times → "can say".
  const w = applyTurnWords(user.id, user.target_lang, out.target_words_user_used_correctly, out.target_words_kiki_introduced);
  // Struggling → Kiki uses less of the new language for the rest of this call.
  const nextDial = out.user_struggling ? brain.lowerCallDial(call.id, user.dial) : dial;
  warmVoice(out.reply);
  const kiki = messages.add({
    userId: user.id, callId: call.id, role: 'kiki', text: out.reply, kind: 'call',
    meta: {
      recasts: out.recasts,
      used: w.used,
      introduced: w.introduced,
      unlocked: w.unlocked,
      struggling: out.user_struggling,
    },
  });

  res.json({
    text: out.reply,
    transcript,
    recasts: out.recasts,
    kikiMessageId: kiki.id,
    action: out.call_should_end ? 'end_call' : null, // goodbye said (or the demo script's closing line)
    suggestion: brain.demoMode() ? out.suggest : null,
    llmError: out.llmError || null,
    unlocked: w.unlocked, // "New word unlocked: office" toast
    dial: nextDial,
    struggling: out.user_struggling && nextDial < dial,
  });
}

export default router;
