// Memory map for English-coaching learners (users.mentor_step = 6).
// After each call, one LLM extraction reads that call's turns and the merge below files what
// the learner said: facts about their world, topics they enjoy, phrases on their way to
// "owned", speaking patterns to fix, and their next big moment. Without an LLM the call's
// recap phrases are still filed, so the map never stays empty after a call.
import { db, memory } from '../db.js';
import { generateJSON } from './llm.js';
import { onCallFinished } from './finishCall.js';

const FACT_CATEGORIES = ['people', 'work_study', 'places', 'hobbies', 'plans', 'about_me'];
const PATTERN_KINDS = ['tense', 'article', 'preposition', 'word_order', 'agreement', 'vocabulary', 'other'];
const LIMITS = { facts: 5, topics: 3, phrases: 5, patterns: 3 };
const OWNED_USES = 3;
const OWNED_DAYS = 2;
const FIXED_AFTER_CALLS = 2;

// ---- Sensitive topics: never stored, whatever the model returns ----
const SENSITIVE = new RegExp(
  '\\b(?:' +
    [
      // health
      'health', 'ill(?:ness)?', 'sick(?:ness)?', 'diseases?', 'diabet\\w*', 'cancer', 'tumou?r', 'asthma', 'covid', 'hiv', 'aids',
      'depress\\w*', 'anxiety', 'mental health', 'therapy', 'therapist', 'psychiatr\\w*', 'medicines?', 'medication', 'surgery',
      'pregnan\\w*', 'miscarriage', 'disabilit\\w*', 'disabled', 'blood pressure', 'sugar patient', 'injur\\w*', 'bimar\\w*',
      // religion and caste
      'religio\\w*', 'hindu\\w*', 'muslim\\w*', 'islam\\w*', 'christian\\w*', 'sikh\\w*', 'jain', 'buddhis\\w*', 'temples?', 'mosques?',
      'masjid', 'mandir', 'church(?:es)?', 'gurudwara', 'gurdwara', 'god', 'allah', 'pray\\w*', 'namaz', 'puja', 'pooja', 'caste', 'castes',
      'dalit', 'brahmin\\w*', 'obc', 'sc/st', 'jaati', 'jati',
      // money and income
      'salary', 'salaries', 'income', 'earns?', 'earning\\w*', 'lakhs?', 'crores?', 'rupees', 'rs', 'inr', 'loans?', 'debts?', 'emi',
      'ctc', 'lpa', 'paid \\d+', 'bank balance', 'savings', 'paisa', 'paise',
      // sexuality and relationships of that kind
      'sex\\w*', 'gay', 'lesbian', 'bisexual', 'transgender', 'queer', 'lgbt\\w*',
      // politics
      'politic\\w*', 'elections?', 'vot(?:e|es|ed|ing)', 'bjp', 'congress party', 'modi', 'rahul gandhi',
      // crime and abuse
      'crimes?', 'criminal', 'arrest\\w*', 'jail', 'prison', 'police case', 'theft', 'stole', 'stolen', 'murder\\w*', 'drugs?',
      'abus\\w*', 'violence', 'violent', 'harass\\w*', 'assault\\w*', 'rape\\w*', 'molest\\w*', 'dowry', 'beat(?:s|en)? me', 'hits? me',
    ].join('|') +
    ')\\b|₹',
  'i',
);
export const isSensitive = (text) => SENSITIVE.test(String(text || ''));

// ---- Small helpers ----
const nowIso = () => new Date().toISOString();
export const indiaDay = (when = Date.now()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(when));
const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const parse = (json, fallback) => {
  try {
    return JSON.parse(json) ?? fallback;
  } catch {
    return fallback;
  }
};
// "I took the lead on…" and "i took the lead on." are the same phrase.
export function normPhrase(text) {
  const p = clean(text, 140)
    .replace(/^["'“‘]+|["'”’]+$/g, '')
    .replace(/[\s.!?…,;:]+$/u, '')
    .trim();
  return p.split(' ').length >= 2 && p.length <= 120 ? p : '';
}
const words = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const saysIt = (lines, phrase) => {
  const target = words(phrase);
  return Boolean(target) && lines.some((l) => (' ' + words(l) + ' ').includes(' ' + target + ' '));
};

// ---- Pure merge rules ----
// One more call's worth of a phrase. Said adds a use and today's date; owned needs
// OWNED_USES uses on OWNED_DAYS different days, and owned never goes back to learning.
export function mergePhrase(row, { said, day }) {
  const days = new Set(row ? parse(row.days, []) : []);
  let uses = row?.uses || 0;
  if (said) {
    uses += 1;
    days.add(day);
  }
  const owned = row?.status === 'owned' || (uses >= OWNED_USES && days.size >= OWNED_DAYS);
  return { uses, days: [...days].sort(), status: owned ? 'owned' : 'learning' };
}

// A later moment replaces an earlier one; an undated one only fills an empty slot.
export function shouldReplaceMoment(current, next) {
  if (!next?.text) return false;
  if (!current?.text) return true;
  return Boolean(next.date && (!current.date || next.date > current.date));
}

// Keeps only well-formed, non-sensitive items within the per-call limits.
export function sanitizeExtraction(json) {
  const out = { facts: [], topics: [], phrases: [], patterns: [], moment: null };
  if (!json || typeof json !== 'object') return out;
  const list = (v) => (Array.isArray(v) ? v : []);
  for (const f of list(json.facts)) {
    const fact = clean(f?.fact, 160);
    if (fact.length < 4 || isSensitive(fact) || isSensitive(f?.about)) continue;
    out.facts.push({
      fact,
      category: FACT_CATEGORIES.includes(f?.category) ? f.category : 'about_me',
      about: clean(f?.about, 40) || null,
    });
    if (out.facts.length >= LIMITS.facts) break;
  }
  for (const t of list(json.topics)) {
    const topic = clean(typeof t === 'string' ? t : t?.topic, 40);
    if (topic.length < 2 || isSensitive(topic)) continue;
    out.topics.push(topic.charAt(0).toUpperCase() + topic.slice(1));
    if (out.topics.length >= LIMITS.topics) break;
  }
  for (const p of list(json.phrases)) {
    const phrase = normPhrase(typeof p === 'string' ? p : p?.phrase);
    if (!phrase || isSensitive(phrase)) continue;
    out.phrases.push({ phrase, said: Boolean(p?.learner_said_it) });
    if (out.phrases.length >= LIMITS.phrases) break;
  }
  for (const p of list(json.patterns)) {
    const said = clean(p?.said, 160);
    const better = clean(p?.better, 160);
    if (!said || !better || words(said) === words(better) || isSensitive(said + ' ' + better)) continue;
    out.patterns.push({ kind: PATTERN_KINDS.includes(p?.kind) ? p.kind : 'other', said, better });
    if (out.patterns.length >= LIMITS.patterns) break;
  }
  const moment = clean(json.moment, 120);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(json.moment_date || '') ? json.moment_date : null;
  if (moment.length >= 4 && !isSensitive(moment)) out.moment = { text: moment, date };
  return out;
}

// ---- Reading a call ----
function callInput(userId, callId) {
  const msgs = db
    .prepare("SELECT role, text, meta FROM messages WHERE call_id = ? AND user_id = ? AND kind = 'call' ORDER BY id")
    .all(callId, userId)
    .map((m) => ({ ...m, meta: parse(m.meta, {}) }));
  const recapRow = db.prepare('SELECT phrases_json FROM recaps WHERE call_id = ? ORDER BY id DESC LIMIT 1').get(callId);
  const recap = recapRow ? parse(recapRow.phrases_json, {}) : {};
  // Practice lines Kiki offered in this call (introduced, maybe not said yet).
  const introduced = msgs.flatMap((m) => (m.role === 'kiki' && Array.isArray(m.meta.exercise?.pattern) ? [m.meta.exercise.pattern[0]] : []));
  return {
    msgs,
    learnerLines: msgs.filter((m) => m.role === 'user').map((m) => m.text),
    crisis: msgs.some((m) => m.meta.special === 'crisis'),
    recapPhrases: Array.isArray(recap.phrases) ? recap.phrases.filter(Boolean) : [],
    introduced,
  };
}

const EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    facts: {
      type: 'array',
      items: {
        type: 'object',
        properties: { fact: { type: 'string' }, category: { type: 'string', enum: FACT_CATEGORIES }, about: { type: 'string' } },
        required: ['fact', 'category', 'about'],
      },
    },
    topics: { type: 'array', items: { type: 'string' } },
    phrases: {
      type: 'array',
      items: { type: 'object', properties: { phrase: { type: 'string' }, learner_said_it: { type: 'boolean' } }, required: ['phrase', 'learner_said_it'] },
    },
    patterns: {
      type: 'array',
      items: {
        type: 'object',
        properties: { kind: { type: 'string', enum: PATTERN_KINDS }, said: { type: 'string' }, better: { type: 'string' } },
        required: ['kind', 'said', 'better'],
      },
    },
    moment: { type: 'string' },
    moment_date: { type: 'string' },
  },
  required: ['facts', 'topics', 'phrases', 'patterns', 'moment', 'moment_date'],
};

const EXTRACT_SYSTEM = `You keep the memory notes of Kiki, an English-speaking coach for adult learners in India.
Read ONE practice call and return JSON:
{"facts":[{"fact":"Has a sister called Meena","category":"people|work_study|places|hobbies|plans|about_me","about":"Meena"}],
 "topics":["Cricket"],
 "phrases":[{"phrase":"I took the lead on","learner_said_it":true}],
 "patterns":[{"kind":"tense|article|preposition|word_order|agreement|vocabulary|other","said":"I am working here since 2022","better":"I have been working here since 2022"}],
 "moment":"HR interview at Infosys on Friday","moment_date":"YYYY-MM-DD or empty"}
Rules:
- Only things the LEARNER clearly said in this call. Never guess, never use what Kiki said as a fact about the learner.
- Facts: short, third person, in English even if the learner spoke another language. At most 5. "about" is who or what the fact is about in 1-3 words; reuse a name from known_subjects when it is the same person or thing.
- Topics: subjects the learner enjoyed talking about, 1-3 words each. At most 3.
- Phrases: useful English phrases practised in this call (the recap phrases count). learner_said_it is true only if the learner said it themselves. Reuse the exact wording from known_phrases when it is the same phrase. At most 5.
- Patterns: at most 3 grammar or word-choice errors that matter when speaking. "said" is the learner's sentence, "better" the corrected one. Ignore speech-recognition noise, single misheard words, Hindi or other-language words and unfinished sentences.
- Moment: the next big event the learner is preparing for (interview, exam, trip), with place and day if said, else "". moment_date: its date as YYYY-MM-DD using "today", else "".
- NEVER include anything about health, religion, caste, money or income, sexuality, politics, crime or abuse.
- Empty lists are fine. Return only the JSON.`;

async function llmExtract(user, call, input) {
  const known = db
    .prepare('SELECT phrase FROM learner_phrases WHERE user_id = ? ORDER BY id DESC LIMIT 20')
    .all(user.id)
    .map((r) => r.phrase);
  const state = parse(db.prepare('SELECT state FROM mentor_calls WHERE call_id = ?').get(call.id)?.state, {});
  const payload = {
    today: indiaDay(Date.parse(call.started_at) || Date.now()),
    goal: clean(user.goal_text, 200),
    mission: state.mission?.title || null,
    recap_phrases: input.recapPhrases,
    known_subjects: memory.subjects(user.id),
    known_phrases: known,
    conversation: input.msgs.slice(-60).map((m) => ({ who: m.role === 'user' ? 'learner' : 'kiki', text: clean(m.text, 300) })),
  };
  const { json } = await generateJSON({
    system: EXTRACT_SYSTEM,
    schema: EXTRACT_SCHEMA,
    messages: [{ role: 'user', text: JSON.stringify(payload) }],
    purpose: 'learner memory',
    temperature: 0.2,
    maxTokens: 700,
  });
  if (!json) throw new Error('memory extraction returned no JSON');
  return json;
}

// ---- Merge (one transaction per call, idempotent) ----
const forgotten = (userId, kind, key) =>
  Boolean(db.prepare('SELECT 1 FROM memory_forgotten WHERE user_id = ? AND kind = ? AND key = ?').get(userId, kind, String(key).toLowerCase()));

export const applyMemory = db.transaction((user, call, input, extracted) => {
  const fresh = db.prepare('SELECT memory_processed_at FROM calls WHERE id = ?').get(call.id);
  if (!fresh || fresh.memory_processed_at) return false;
  const stamp = nowIso();
  const day = indiaDay(Date.parse(call.ended_at || call.started_at) || Date.now());

  if (extracted && !input.crisis) {
    const facts = [
      ...extracted.facts,
      ...extracted.topics.map((t) => ({ fact: t, category: 'topic', about: t })),
    ].filter((f) => !forgotten(user.id, 'fact', f.fact));
    memory.add(user.id, facts, call.id);
  }

  // Phrases: what the recap shows the learner said, lines Kiki introduced, and the model's list.
  if (!input.crisis) {
    const perCall = new Map();
    const note = (text, said) => {
      const phrase = normPhrase(text);
      if (!phrase || isSensitive(phrase)) return;
      const key = phrase.toLowerCase();
      const prev = perCall.get(key);
      perCall.set(key, { phrase: prev?.phrase || phrase, said: Boolean(prev?.said || said) });
    };
    for (const p of input.recapPhrases) note(p, true);
    for (const p of input.introduced) note(p, saysIt(input.learnerLines, p));
    for (const p of extracted?.phrases || []) note(p.phrase, p.said || saysIt(input.learnerLines, p.phrase));
    for (const { phrase, said } of [...perCall.values()].slice(0, 8)) {
      if (forgotten(user.id, 'phrase', phrase)) continue;
      const row = db.prepare('SELECT * FROM learner_phrases WHERE user_id = ? AND phrase = ?').get(user.id, phrase);
      const next = mergePhrase(row, { said, day });
      if (row)
        db.prepare('UPDATE learner_phrases SET uses = ?, days = ?, status = ?, last_used_at = coalesce(?, last_used_at) WHERE id = ?').run(
          next.uses, JSON.stringify(next.days), next.status, said ? stamp : null, row.id,
        );
      else
        db.prepare(
          'INSERT INTO learner_phrases (user_id, phrase, status, uses, days, first_call_id, last_used_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(user.id, phrase, next.status, next.uses, JSON.stringify(next.days), call.id, said ? stamp : null, stamp);
    }
  }

  // Patterns: a later call where the learner says the better form counts towards "fixed".
  const open = db.prepare("SELECT * FROM learner_patterns WHERE user_id = ? AND status = 'open' AND (last_call_id IS NULL OR last_call_id < ?)").all(user.id, call.id);
  for (const p of open) {
    if (!saysIt(input.learnerLines, p.better)) continue;
    const calls = p.fixed_calls + 1;
    db.prepare('UPDATE learner_patterns SET fixed_calls = ?, status = ? WHERE id = ?').run(calls, calls >= FIXED_AFTER_CALLS ? 'fixed' : 'open', p.id);
  }
  for (const p of extracted?.patterns || []) {
    if (forgotten(user.id, 'pattern', p.kind + '|' + p.better)) continue;
    db.prepare(
      `INSERT INTO learner_patterns (user_id, kind, said, better, count, last_call_id, last_seen_at, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
       ON CONFLICT (user_id, kind, better) DO UPDATE SET count = count + 1, said = excluded.said, status = 'open', fixed_calls = 0,
         last_call_id = excluded.last_call_id, last_seen_at = excluded.last_seen_at`,
    ).run(user.id, p.kind, p.said, p.better, call.id, stamp, stamp);
  }

  if (extracted?.moment) {
    const u = db.prepare('SELECT moment_text, moment_date FROM users WHERE id = ?').get(user.id);
    if (shouldReplaceMoment({ text: u.moment_text, date: u.moment_date }, extracted.moment))
      db.prepare('UPDATE users SET moment_text = ?, moment_date = ? WHERE id = ?').run(extracted.moment.text, extracted.moment.date, user.id);
  }

  db.prepare('UPDATE calls SET memory_processed_at = ? WHERE id = ? AND memory_processed_at IS NULL').run(stamp, call.id);
  return true;
});

// Reads one ended call and files it. Never throws. `extract` replaces the LLM (tests).
export async function processCall(callId, { extract = llmExtract } = {}) {
  try {
    const call = db.prepare('SELECT * FROM calls WHERE id = ?').get(callId);
    if (!call || !call.ended_at || call.memory_processed_at) return false;
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(call.user_id);
    if (!user || user.mentor_step !== 6) return false;
    const input = callInput(user.id, call.id);
    let extracted = null;
    if (!input.crisis && input.learnerLines.length) {
      try {
        extracted = sanitizeExtraction(await extract(user, call, input));
      } catch (e) {
        // Keyless demo mode, daily limit or a failed request: recap phrases only.
        console.warn(`[memory] call ${call.id}: extraction skipped (${String(e?.message || e).slice(0, 120)})`);
      }
    }
    return applyMemory(user, call, input, extracted);
  } catch (e) {
    console.error(`[memory] call ${callId} could not be filed`, e);
    return false;
  }
}

// On start: ended calls from the last 24 hours that were never filed (e.g. a restart mid-job).
export async function processBacklog({ extract } = {}) {
  const since = new Date(Date.now() - 24 * 3600000).toISOString();
  const rows = db
    .prepare(
      `SELECT c.id FROM calls c JOIN users u ON u.id = c.user_id
       WHERE u.mentor_step = 6 AND c.ended_at IS NOT NULL AND c.ended_at >= ? AND c.memory_processed_at IS NULL ORDER BY c.id`,
    )
    .all(since);
  for (const { id } of rows) await processCall(id, extract ? { extract } : {});
  return rows.length;
}

// The hang-up never waits: the job runs after finishCall's transaction has committed.
onCallFinished((user, call) => {
  if (user?.mentor_step !== 6) return;
  setImmediate(() => processCall(call.id));
});

// ---- Feeding the next call: at most 10 short items ----
export function memoryContext(userId) {
  const u = db.prepare('SELECT goal_text, goal_category, moment_text, moment_date FROM users WHERE id = ?').get(userId);
  if (!u) return [];
  const items = [];
  if (u.goal_text) items.push({ type: 'goal', text: clean(u.goal_text, 160) });
  if (u.moment_text) items.push({ type: 'moment', text: u.moment_text, date: u.moment_date || null });
  for (const f of db
    .prepare("SELECT fact, about, category FROM memory_facts WHERE user_id = ? AND coalesce(category, '') != 'topic' ORDER BY id DESC LIMIT 3")
    .all(userId))
    items.push({ type: 'fact', text: f.fact, about: f.about, category: f.category });
  for (const p of db
    .prepare("SELECT phrase FROM learner_phrases WHERE user_id = ? AND status = 'learning' ORDER BY coalesce(last_used_at, created_at), id LIMIT 2")
    .all(userId))
    items.push({ type: 'phrase', text: p.phrase });
  for (const p of db
    .prepare("SELECT said, better FROM learner_patterns WHERE user_id = ? AND status = 'open' ORDER BY count DESC, last_seen_at DESC LIMIT 2")
    .all(userId))
    items.push({ type: 'pattern', text: p.better, said: p.said });
  const topic = db.prepare("SELECT fact FROM memory_facts WHERE user_id = ? AND category = 'topic' ORDER BY id DESC LIMIT 1").get(userId);
  if (topic) items.push({ type: 'topic', text: topic.fact });
  return items.slice(0, 10);
}

// ---- The learner's own view of their map (GET /mentor-api/memory) ----
const dayOf = (iso) => (iso ? indiaDay(Date.parse(iso)) : null);
export function memoryView(userId) {
  const u = db.prepare('SELECT goal_text, goal_category, moment_text, moment_date, deadline_date FROM users WHERE id = ?').get(userId) || {};
  const today = indiaDay();
  const daysLeft = u.deadline_date ? Math.round((Date.parse(u.deadline_date) - Date.parse(today)) / 86400000) : null;
  const facts = db
    .prepare('SELECT f.id, f.fact, f.category, f.about, f.created_at, c.started_at FROM memory_facts f LEFT JOIN calls c ON c.id = f.call_id AND c.user_id = f.user_id WHERE f.user_id = ? ORDER BY f.id DESC')
    .all(userId);
  const phrases = db
    .prepare('SELECT p.*, c.started_at FROM learner_phrases p LEFT JOIN calls c ON c.id = p.first_call_id WHERE p.user_id = ? ORDER BY coalesce(p.last_used_at, p.created_at) DESC, p.id DESC')
    .all(userId)
    .map((p) => ({ id: p.id, phrase: p.phrase, status: p.status, uses: p.uses, days: parse(p.days, []).length, fromCall: dayOf(p.started_at || p.created_at) }));
  const patterns = db
    .prepare("SELECT * FROM learner_patterns WHERE user_id = ? AND status = 'open' ORDER BY count DESC, last_seen_at DESC")
    .all(userId)
    .map((p) => ({ id: p.id, kind: p.kind, said: p.said, better: p.better, count: p.count, fromCall: dayOf(p.last_seen_at) }));
  const updatedAt = db.prepare('SELECT max(memory_processed_at) at FROM calls WHERE user_id = ?').get(userId).at || null;
  return {
    goal: {
      text: u.goal_text || null,
      category: u.goal_category || null,
      moment: u.moment_text || null,
      momentDate: u.moment_date || null,
      deadline: u.deadline_date || null,
      daysLeft,
    },
    world: facts
      .filter((f) => f.category !== 'topic')
      .map((f) => ({ id: f.id, fact: f.fact, category: f.category || 'about_me', about: f.about, fromCall: dayOf(f.started_at || f.created_at) })),
    learning: phrases.filter((p) => p.status === 'learning').map(({ status, ...p }) => p),
    owned: phrases.filter((p) => p.status === 'owned').map(({ status, ...p }) => p),
    patterns,
    topics: facts.filter((f) => f.category === 'topic').map((f) => ({ id: f.id, fact: f.fact, fromCall: dayOf(f.started_at || f.created_at) })),
    updatedAt,
  };
}

// Edits one of the learner's own facts. Returns 'ok', 'invalid' or 'not_found'.
export function editFact(userId, id, text) {
  const fact = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (fact.length < 2 || fact.length > 160 || isSensitive(fact)) return 'invalid';
  const changed = db.prepare('UPDATE memory_facts SET fact = ? WHERE id = ? AND user_id = ?').run(fact, id, userId).changes;
  return changed ? 'ok' : 'not_found';
}

// Deletes one of the learner's own items for good: it is remembered as forgotten, so a later
// call never files the same fact, phrase or pattern again.
const DELETABLE = {
  fact: { table: 'memory_facts', key: (r) => r.fact },
  phrase: { table: 'learner_phrases', key: (r) => r.phrase },
  pattern: { table: 'learner_patterns', key: (r) => r.kind + '|' + r.better },
};
export const forgetItem = db.transaction((userId, kind, id) => {
  const spec = DELETABLE[kind];
  if (!spec) return false;
  const row = db.prepare(`SELECT * FROM ${spec.table} WHERE id = ? AND user_id = ?`).get(id, userId);
  if (!row) return false;
  db.prepare('INSERT OR IGNORE INTO memory_forgotten (user_id, kind, key) VALUES (?, ?, ?)').run(userId, kind, spec.key(row).toLowerCase());
  db.prepare(`DELETE FROM ${spec.table} WHERE id = ? AND user_id = ?`).run(id, userId);
  return true;
});
