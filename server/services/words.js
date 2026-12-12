// Word map ("My words", plan §8).
// - Words Kiki introduces → status "understands".
// - Words the person uses correctly → correct_uses + 1; at 3 → "can_say".
import { words } from '../db.js';

export const CAN_SAY_AT = 3;

// Very common words in the four languages (romanised + script) that shouldn't count.
const STOPWORDS = new Set(
  `a an the is am are was were be been i you he she it we they me my your his her our their to and or but of in on at for
  with from this that these those so do did does not no yes ok okay oh hi hello bye very just also too
  hai hain ho tha thi the ka ki ke ko se mein main mai me aur toh to bhi ye yeh wo woh kya kaise haan han nahi na ji
  हाँ है हैं था थी का की के को से में मैं और तो भी यह वह क्या नहीं
  naan nee avan aval adhu idhu illa aama enna nu um
  naanu neenu avanu avalu adu idu illa houdu enu
  ನಾನು ನೀನು ಅದು ಇದು ಹೌದು`.split(/\s+/),
);

// Lower-case single words only; drop punctuation, stopwords and junk.
export function cleanWord(raw) {
  const w = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/^[^\p{L}\p{M}]+|[^\p{L}\p{M}]+$/gu, '');
  if (!w || w.length < 2 || w.length > 30 || /\s/.test(w) || STOPWORDS.has(w)) return null;
  return w;
}

const uniqueClean = (list) => [...new Set((list || []).map(cleanWord).filter(Boolean))];

/**
 * Apply one turn's words. Returns what changed:
 * { used: [...clean words used correctly], introduced: [...newly added], unlocked: [...turned can_say now] }
 */
export function applyTurnWords(userId, lang, usedRaw, introducedRaw) {
  const used = uniqueClean(usedRaw);
  const introduced = [];
  const unlocked = [];

  for (const w of uniqueClean(introducedRaw)) {
    if (!words.get(userId, w)) {
      words.insert(userId, w, lang, 'understands', 0);
      introduced.push(w);
    }
  }
  for (const w of used) {
    const row = words.get(userId, w);
    const uses = (row?.correct_uses || 0) + 1;
    const status = uses >= CAN_SAY_AT ? 'can_say' : 'understands';
    if (!row) words.insert(userId, w, lang, status, uses);
    else words.setUses(userId, w, uses, row.status === 'can_say' ? 'can_say' : status);
    if (status === 'can_say' && row?.status !== 'can_say') unlocked.push(w);
  }
  return { used, introduced, unlocked };
}

// GET /api/words shape: both lists with counts.
export function wordLists(userId, lang = null) {
  const rows = words.list(userId).filter((r) => !lang || r.lang === lang).map((r) => ({ word: r.word, lang: r.lang, status: r.status, correctUses: r.correct_uses, firstSeen: r.first_seen }));
  const canSay = rows.filter((r) => r.status === 'can_say');
  const understands = rows.filter((r) => r.status !== 'can_say');
  return { understands, canSay, counts: { understands: understands.length, canSay: canSay.length }, canSayAt: CAN_SAY_AT };
}
