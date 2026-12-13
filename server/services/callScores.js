// Scores for one English-coaching call: fluency, grammar, vocabulary, pronunciation and
// confidence on a 1–5 scale, plus a "win" quote and one new phrase. One row per call.
// The model's JSON is checked in code; an invalid reply is retried once and then dropped,
// so a call either has a complete, valid row or none at all.
import { db } from '../db.js';
import { config } from '../config.js';
import { generateJSON } from './llm.js';
import { onCallFinished } from './finishCall.js';

db.exec(`CREATE TABLE IF NOT EXISTS call_scores (
  call_id INTEGER PRIMARY KEY, user_id TEXT NOT NULL,
  fluency INTEGER, grammar INTEGER, vocabulary INTEGER, pronunciation INTEGER, confidence INTEGER,
  win TEXT, new_phrase TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS call_scores_owner ON call_scores(user_id, call_id);`);

export const SCORE_KEYS = ['fluency', 'grammar', 'vocabulary', 'pronunciation', 'confidence'];
const TEXT_KEYS = ['win', 'newPhrase'];

const score = { type: ['integer', 'null'], minimum: 1, maximum: 5 };
const text = { type: ['string', 'null'], maxLength: 120 };
const SCHEMA = {
  type: 'object',
  properties: Object.fromEntries([...SCORE_KEYS.map((k) => [k, score]), ...TEXT_KEYS.map((k) => [k, text])]),
  required: [...SCORE_KEYS, ...TEXT_KEYS],
};

const SYSTEM = `You score one English speaking-practice call from its transcript. Be fair and encouraging, never generous.
Return only JSON with these keys: fluency, grammar, vocabulary, pronunciation, confidence (integers 1-5, or null if the call gives no evidence), win, newPhrase.
Rubric:
- fluency: 1 = single words or long silences, 3 = full sentences with pauses, 5 = flows easily.
- grammar: 1 = meaning often unclear, 3 = understandable with regular slips, 5 = rare slips.
- vocabulary: 1 = very basic or mostly native-language words, 3 = enough for the moment, 5 = varied and precise.
- pronunciation: score ONLY from the repeat_after_me results provided. If there are none, return null. You cannot hear audio.
- confidence: 1 = gave up or switched language often, 5 = kept going and tried new things.
- win: the learner's best English sentence from this call, quoted exactly as they said it (at most 120 characters), or null.
- newPhrase: one useful English phrase the learner practised or met in this call (at most 120 characters), or null.
Score only what the LEARNER said, never Kiki's lines. Ignore speech-recognition noise.`;

// The JSON as a clean row, or null if anything is missing or out of range.
export function validateScores(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const out = {};
  for (const key of SCORE_KEYS) {
    if (!Object.hasOwn(json, key)) return null;
    const v = json[key];
    if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 5)) return null;
    out[key] = v;
  }
  for (const key of TEXT_KEYS) {
    if (!Object.hasOwn(json, key)) return null;
    const v = json[key];
    if (v === null) out[key] = null;
    else if (typeof v === 'string' && v.length <= 120) out[key] = v.trim().replace(/[<>]/g, '') || null;
    else return null;
  }
  return out;
}

// Repeat-after-me results recorded during the call. The call screen does not record any yet,
// so pronunciation stays null ("Not measured yet") until it does.
export function repeatResults(callId) {
  try {
    const state = JSON.parse(db.prepare('SELECT state FROM mentor_calls WHERE call_id=?').get(callId)?.state || '{}');
    return Array.isArray(state.repeatAfterMe) ? state.repeatAfterMe.slice(0, 10) : [];
  } catch {
    return [];
  }
}

function transcript(callId) {
  return db
    .prepare("SELECT role, text, meta FROM messages WHERE call_id=? AND kind='call' ORDER BY id")
    .all(callId);
}

async function llmScore(user, call, input) {
  if (!config.llm.enabled) throw new Error('LLM key not set');
  const { json } = await generateJSON({
    system: SYSTEM,
    schema: SCHEMA,
    messages: [{ role: 'user', text: JSON.stringify({ goal: String(user.goal_text || '').slice(0, 200), ...input }) }],
    purpose: 'call scores',
    temperature: 0.2,
    maxTokens: 300,
  });
  return json;
}

// Scores one ended call. Never throws. `score` replaces the LLM in tests.
// Returns the saved row, or null when nothing was saved.
export async function scoreCall(callId, { score: scorer = llmScore } = {}) {
  try {
    const call = db.prepare('SELECT * FROM calls WHERE id=?').get(callId);
    if (!call?.ended_at) return null;
    if (db.prepare('SELECT 1 FROM call_scores WHERE call_id=?').get(callId)) return null;
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(call.user_id);
    if (!user || user.mentor_step !== 6) return null;
    const rows = transcript(callId);
    if (rows.some((m) => /"special":"crisis"/.test(m.meta || ''))) return null;
    const learner = rows.filter((m) => m.role === 'user' && m.text?.trim());
    if (!learner.length) return null;
    const repeats = repeatResults(callId);
    const input = {
      conversation: rows.slice(-60).map((m) => ({ who: m.role === 'user' ? 'learner' : 'kiki', text: String(m.text || '').slice(0, 300) })),
      repeat_after_me: repeats,
    };
    let valid = null;
    for (let attempt = 0; attempt < 2 && !valid; attempt++) {
      try {
        valid = validateScores(await scorer(user, call, input));
      } catch (e) {
        if (/LLM key not set/.test(e?.message)) return null; // keyless: no retry, nothing saved
        valid = null;
      }
    }
    if (!valid) {
      console.warn(`[scores] call ${callId}: no valid scores after one retry; nothing saved`);
      return null;
    }
    if (!repeats.length) valid.pronunciation = null;
    db.prepare(
      `INSERT OR IGNORE INTO call_scores(call_id,user_id,fluency,grammar,vocabulary,pronunciation,confidence,win,new_phrase,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run(callId, user.id, valid.fluency, valid.grammar, valid.vocabulary, valid.pronunciation, valid.confidence, valid.win, valid.newPhrase, new Date().toISOString());
    return valid;
  } catch (e) {
    console.error(`[scores] call ${callId} could not be scored`, e);
    return null;
  }
}

// After hang-up, outside finishCall's transaction.
onCallFinished((user, call) => {
  if (user?.mentor_step !== 6) return;
  setImmediate(() => scoreCall(call.id));
});
