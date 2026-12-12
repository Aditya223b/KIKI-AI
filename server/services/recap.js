// Recap card after a call (plan §10.3): "Today you said: 'I went to the office', …",
// new words, and the dial change ("Next call: 30% English").
import { messages, calls, recaps } from '../db.js';
import { afterCall } from './dial.js';

// Kiki recasts in second person ("you went to the office"); the recap quotes the learner,
// so for English switch to first person ("I went to the office").
export function toFirstPerson(phrase) {
  return phrase
    .replace(/\byou were\b/gi, 'I was')
    .replace(/\byou are\b/gi, 'I am')
    .replace(/\byou're\b/gi, "I'm")
    .replace(/\byou've\b/gi, "I've")
    .replace(/\byourself\b/gi, 'myself')
    .replace(/\byours\b/gi, 'mine')
    .replace(/\byour\b/gi, 'my')
    .replace(/\byou\b/gi, 'I')
    .replace(/\bi\b/g, 'I');
}

const unique = (list) => [...new Set(list.filter(Boolean))];

// Hinglish giveaway words: a sentence with these isn't one to quote back as "you said in English".
const HINGLISH = new Set('hai hain tha thi mujhe main mera meri kuch nahi nahin ka ki ke ko ne se mein waise laga lagi lagta aur toh bhi kya kyun achha accha haan'.split(' '));
export function mostlyEnglish(line) {
  if (/[^\x00-\x7F’‘“”…]/.test(line)) return false; // other scripts
  const words = line.toLowerCase().match(/[a-z']+/g) || [];
  return words.length > 0 && words.filter((w) => HINGLISH.has(w)).length === 0;
}

export function buildRecap({ user, call, durationSec }) {
  const all = messages.listCall(call.id, 1000);
  const userLines = all.filter((m) => m.role === 'user').map((m) => m.text);
  if (!userLines.length) return null; // nothing said: no recap, just the call log

  const kiki = all.filter((m) => m.role === 'kiki');
  // After a crisis moment, a cheerful "you learned 3 words!" card would be wrong: no recap.
  if (kiki.some((m) => m.meta?.special === 'crisis')) return null;
  const english = user.target_lang === 'English';
  const recast = unique(
    kiki.flatMap((m) => (m.meta.recasts || []).map((r) => r.natural_version)).map((p) => (english ? toFirstPerson(p) : p)),
  );
  // Fill up with the person's own longer sentences if Kiki didn't recast much, but not
  // sentences Kiki recast (the recap shows the natural version instead of the slip).
  // Only for English practice, only sentences that are really in English, and never turns that
  // triggered a guardrail or noise reply.
  const own = !english
    ? []
    : all
        .filter((m, i) => m.role === 'user' && !(all[i + 1]?.role === 'kiki' && (all[i + 1].meta.recasts?.length || all[i + 1].meta.special)))
        .map((m) => m.text)
        .filter((l) => l.split(/\s+/).length >= 3 && l.length <= 90 && mostlyEnglish(l));
  const exercises = kiki.map(m => m.meta.exercise).filter(Boolean);
  const phrases = exercises.length
    ? unique(exercises.flatMap(e => [e.said, e.swapped])).slice(0, 3)
    : unique([...recast, ...own]).slice(0, 3);

  const used = unique(kiki.flatMap((m) => m.meta.used || []));
  const newWords = unique(kiki.flatMap((m) => m.meta.introduced || []));
  const unlocked = unique(kiki.flatMap((m) => m.meta.unlocked || []));

  calls.setTargetWords(call.id, used.length);
  const dial = afterCall(user, used.length);

  return {
    callId: call.id,
    durationSec,
    turns: userLines.length,
    phrases,
    wordsUsed: used,
    newWords,
    unlocked,
    dial: { ...dial, target: user.target_lang, mother: user.mother_tongue },
  };
}

export function postRecap(userId, recap) {
  recaps.add(recap.callId, recap);
  return messages.add({ userId, callId: recap.callId, role: 'kiki', text: 'Call recap', kind: 'system', meta: { recap } });
}
