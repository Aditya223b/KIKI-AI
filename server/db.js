// SQLite setup. The database file lives in DATA_DIR (a Docker volume in production).
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.js';
import { isSensitive } from './services/sensitive.js';

fs.mkdirSync(config.dataDir, { recursive: true });

export const dbPath = path.join(config.dataDir, 'kiki.db');
export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    name          TEXT,
    mother_tongue TEXT,
    target_lang   TEXT,
    goal          TEXT,
    call_time     TEXT,
    dial          INTEGER DEFAULT 20,
    onboarded     INTEGER DEFAULT 0,
    created_at    TEXT
  );

  CREATE TABLE IF NOT EXISTS memory_facts (
    id         INTEGER PRIMARY KEY,
    user_id    TEXT,
    fact       TEXT,
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS calls (
    id                 INTEGER PRIMARY KEY,
    user_id            TEXT,
    started_at         TEXT,
    ended_at           TEXT,
    target_words_count INTEGER DEFAULT 0,
    noise_failures     INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS messages (
    id         INTEGER PRIMARY KEY,
    user_id    TEXT,
    call_id    INTEGER NULL,
    role       TEXT,   -- 'user' | 'kiki'
    text       TEXT,
    kind       TEXT,   -- 'chat' | 'call' | 'system'
    created_at TEXT
  );

  CREATE TABLE IF NOT EXISTS words (
    user_id      TEXT,
    word         TEXT,
    lang         TEXT,
    status       TEXT,  -- 'understands' | 'can_say'
    correct_uses INTEGER DEFAULT 0,
    first_seen   TEXT,
    PRIMARY KEY (user_id, word)
  );

  CREATE TABLE IF NOT EXISTS recaps (
    id           INTEGER PRIMARY KEY,
    call_id      INTEGER,
    phrases_json TEXT,
    created_at   TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_messages_user ON messages(user_id, id);
  CREATE INDEX IF NOT EXISTS idx_facts_user    ON memory_facts(user_id);
  CREATE INDEX IF NOT EXISTS idx_calls_user    ON calls(user_id);
`);

export function dbHealthy() {
  try {
    return db.prepare('SELECT 1 AS ok').get().ok === 1;
  } catch {
    return false;
  }
}

// ---- Migrations for databases created by earlier versions ----
const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!userCols.includes('onboarding_step')) db.exec('ALTER TABLE users ADD COLUMN onboarding_step TEXT'); // name → language → goal → level → calltime → ready
// Memory facts carry a category ("people", "work_study"…), what they're about ("Boss") and
// where Kiki heard them, for the memory map.
const factCols = db.prepare('PRAGMA table_info(memory_facts)').all().map((c) => c.name);
if (!factCols.includes('category')) db.exec('ALTER TABLE memory_facts ADD COLUMN category TEXT');
if (!factCols.includes('about')) db.exec('ALTER TABLE memory_facts ADD COLUMN about TEXT');
if (!factCols.includes('call_id')) db.exec('ALTER TABLE memory_facts ADD COLUMN call_id INTEGER');

// Memory map for English-coaching learners: phrases on their way to "owned", speaking
// patterns to fix, and items the learner deleted (so they are never re-added).
db.exec(`
  CREATE TABLE IF NOT EXISTS learner_phrases (
    id            INTEGER PRIMARY KEY,
    user_id       TEXT NOT NULL,
    phrase        TEXT NOT NULL COLLATE NOCASE,
    status        TEXT NOT NULL DEFAULT 'learning' CHECK (status IN ('learning','owned')),
    uses          INTEGER NOT NULL DEFAULT 0,
    days          TEXT NOT NULL DEFAULT '[]', -- JSON list of YYYY-MM-DD (Asia/Kolkata) it was said on
    first_call_id INTEGER,
    last_used_at  TEXT,
    created_at    TEXT,
    UNIQUE (user_id, phrase)
  );
  CREATE TABLE IF NOT EXISTS learner_patterns (
    id           INTEGER PRIMARY KEY,
    user_id      TEXT NOT NULL,
    kind         TEXT NOT NULL,
    said         TEXT NOT NULL,
    better       TEXT NOT NULL COLLATE NOCASE,
    count        INTEGER NOT NULL DEFAULT 0,
    status       TEXT NOT NULL DEFAULT 'open', -- 'open' | 'fixed'
    fixed_calls  INTEGER NOT NULL DEFAULT 0,   -- later calls where the learner said the better form
    last_call_id INTEGER,
    last_seen_at TEXT,
    created_at   TEXT,
    UNIQUE (user_id, kind, better)
  );
  CREATE TABLE IF NOT EXISTS memory_forgotten (
    user_id TEXT NOT NULL,
    kind    TEXT NOT NULL, -- 'fact' | 'phrase' | 'pattern'
    key     TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (user_id, kind, key)
  );
  CREATE INDEX IF NOT EXISTS idx_phrases_user  ON learner_phrases(user_id);
  CREATE INDEX IF NOT EXISTS idx_patterns_user ON learner_patterns(user_id);
`);
const callCols = db.prepare('PRAGMA table_info(calls)').all().map((c) => c.name);
if (!callCols.includes('memory_processed_at')) db.exec('ALTER TABLE calls ADD COLUMN memory_processed_at TEXT');
// The learner's next big moment ("HR interview at Infosys on Friday") and its date, if known.
if (!userCols.includes('moment_text')) db.exec('ALTER TABLE users ADD COLUMN moment_text TEXT');
if (!userCols.includes('moment_date')) db.exec('ALTER TABLE users ADD COLUMN moment_date TEXT');

const messageCols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
if (!messageCols.includes('meta')) db.exec('ALTER TABLE messages ADD COLUMN meta TEXT'); // JSON: voice note, buttons…

// ---- Queries ----
const now = () => new Date().toISOString();

function parseMessage(row) {
  if (!row) return row;
  let meta = {};
  try {
    meta = row.meta ? JSON.parse(row.meta) : {};
  } catch {
    meta = {};
  }
  return { ...row, meta };
}

export const users = {
  get: (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id),
  create: (id) => {
    db.prepare('INSERT INTO users (id, created_at) VALUES (?, ?)').run(id, now());
    return users.get(id);
  },
  update: (id, fields) => {
    const allowed = ['name', 'mother_tongue', 'target_lang', 'goal', 'call_time', 'dial', 'onboarded', 'onboarding_step'];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (keys.length) {
      db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({
        ...Object.fromEntries(keys.map((k) => [k, fields[k]])),
        id,
      });
    }
    return users.get(id);
  },
  // Wipes everything stored for one user (used by "Reset demo").
  deleteAll: db.transaction((id) => {
    db.prepare('DELETE FROM recaps WHERE call_id IN (SELECT id FROM calls WHERE user_id = ?)').run(id);
    for (const table of ['messages', 'memory_facts', 'learner_phrases', 'learner_patterns', 'memory_forgotten', 'calls', 'words']) {
      db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id);
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }),
};

export const messages = {
  add: ({ userId, callId = null, role, text, kind = 'chat', meta = {} }) => {
    const info = db
      .prepare(
        'INSERT INTO messages (user_id, call_id, role, text, kind, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(userId, callId, role, text, kind, JSON.stringify(meta), now());
    return messages.get(info.lastInsertRowid);
  },
  get: (id) => parseMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(id)),
  listChat: (userId) =>
    db
      .prepare("SELECT * FROM messages WHERE user_id = ? AND kind IN ('chat', 'system') ORDER BY id")
      .all(userId)
      .map(parseMessage),
  setMeta: (id, patch) => {
    const msg = messages.get(id);
    if (!msg) return null;
    db.prepare('UPDATE messages SET meta = ? WHERE id = ?').run(JSON.stringify({ ...msg.meta, ...patch }), id);
    return messages.get(id);
  },
  // The last `limit` spoken messages (voice notes and call turns), oldest first.
  listRecentTalk: (userId, limit = 14) =>
    db
      .prepare(
        `SELECT * FROM (SELECT * FROM messages WHERE user_id = ? AND (kind = 'call' OR (kind = 'chat' AND (meta LIKE '%"voice":true%' OR meta LIKE '%"typed":true%')))
         ORDER BY id DESC LIMIT ?) ORDER BY id`,
      )
      .all(userId, limit)
      .map(parseMessage),
  // The last `limit` messages of a call, oldest first.
  listCall: (callId, limit = 12) =>
    db
      .prepare('SELECT * FROM (SELECT * FROM messages WHERE call_id = ? AND kind = ? ORDER BY id DESC LIMIT ?) ORDER BY id')
      .all(callId, 'call', limit)
      .map(parseMessage),
  // The latest call offer that hasn't been answered yet, if any.
  pendingOffer: (userId) => {
    const rows = db
      .prepare("SELECT * FROM messages WHERE user_id = ? AND kind = 'chat' AND role = 'kiki' ORDER BY id DESC LIMIT 5")
      .all(userId)
      .map(parseMessage);
    const offer = rows.find((m) => m.meta.offer === 'call');
    return offer && !offer.meta.answered ? offer : null;
  },
};

export const calls = {
  create: (userId) => {
    const info = db.prepare('INSERT INTO calls (user_id, started_at) VALUES (?, ?)').run(userId, now());
    return calls.get(info.lastInsertRowid);
  },
  get: (id) => db.prepare('SELECT * FROM calls WHERE id = ?').get(id),
  end: (id) => {
    db.prepare('UPDATE calls SET ended_at = ? WHERE id = ? AND ended_at IS NULL').run(now(), id);
    return calls.get(id);
  },
  // How many times Kiki has spoken in this call (drives the demo script position).
  kikiTurns: (id) =>
    db.prepare("SELECT COUNT(*) AS n FROM messages WHERE call_id = ? AND role = 'kiki'").get(id).n,
  // Any call left open (tab closed mid-call) gets closed when a new one starts.
  closeOpen: (userId) =>
    db.prepare('UPDATE calls SET ended_at = ? WHERE user_id = ? AND ended_at IS NULL').run(now(), userId),
};

db.exec(`
  CREATE TABLE IF NOT EXISTS llm_usage (
    day           TEXT,     -- YYYY-MM-DD in Pacific time (when Google resets daily quotas)
    provider      TEXT,
    model         TEXT,
    requests      INTEGER DEFAULT 0,  -- every HTTP request sent, including retries
    failures      INTEGER DEFAULT 0,
    rate_limited  INTEGER DEFAULT 0,  -- 429 "quota exceeded" answers
    input_tokens  INTEGER DEFAULT 0,
    output_tokens INTEGER DEFAULT 0,
    PRIMARY KEY (day, provider, model)
  );
`);

export const memory = {
  list: (userId, limit = 20) =>
    db.prepare('SELECT fact FROM memory_facts WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit).map((r) => r.fact).reverse(),
  // Every fact with its category, subject and source, oldest first (memory map).
  all: (userId) => db.prepare('SELECT * FROM memory_facts WHERE user_id = ? ORDER BY id').all(userId),
  // The names Kiki already files facts under, so new facts reuse them ("Boss", not "My boss").
  subjects: (userId, limit = 15) =>
    db
      .prepare("SELECT about FROM memory_facts WHERE user_id = ? AND about IS NOT NULL AND about != '' GROUP BY about ORDER BY MAX(id) DESC LIMIT ?")
      .all(userId, limit)
      .map((r) => r.about),
  // Adds facts that aren't already known (case-insensitive) and keeps the newest 40.
  // A fact is a string or { fact, category, about }.
  add: db.transaction((userId, facts, callId = null) => {
    const known = new Set(memory.list(userId, 100).map((f) => f.toLowerCase()));
    for (const raw of facts || []) {
      const item = typeof raw === 'string' ? { fact: raw } : raw || {};
      const fact = String(item.fact || '').trim().slice(0, 160);
      // The blocklist applies to every channel that saves memory: calls, WhatsApp and the web.
      if (fact.length < 4 || known.has(fact.toLowerCase()) || isSensitive(fact) || isSensitive(item.about)) continue;
      known.add(fact.toLowerCase());
      db.prepare('INSERT INTO memory_facts (user_id, fact, category, about, call_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        userId,
        fact,
        item.category || null,
        item.about ? String(item.about).trim().slice(0, 40) : null,
        callId,
        now(),
      );
    }
  }),
};

export const words = {
  known: (userId, limit = 40) =>
    db.prepare('SELECT word FROM words WHERE user_id = ? ORDER BY correct_uses DESC, first_seen DESC LIMIT ?').all(userId, limit).map((r) => r.word),
};

Object.assign(words, {
  get: (userId, word) => db.prepare('SELECT * FROM words WHERE user_id = ? AND word = ?').get(userId, word),
  insert: (userId, word, lang, status, correctUses = 0) =>
    db
      .prepare('INSERT OR IGNORE INTO words (user_id, word, lang, status, correct_uses, first_seen) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, word, lang, status, correctUses, now()),
  setUses: (userId, word, correctUses, status) =>
    db.prepare('UPDATE words SET correct_uses = ?, status = ? WHERE user_id = ? AND word = ?').run(correctUses, status, userId, word),
  list: (userId) => db.prepare('SELECT * FROM words WHERE user_id = ? ORDER BY correct_uses DESC, first_seen DESC').all(userId),
});

Object.assign(calls, {
  setTargetWords: (id, n) => db.prepare('UPDATE calls SET target_words_count = ? WHERE id = ?').run(n, id),
});

export const recaps = {
  add: (callId, recap) => {
    db.prepare('INSERT INTO recaps (call_id, phrases_json, created_at) VALUES (?, ?, ?)').run(callId, JSON.stringify(recap), now());
  },
};

Object.assign(calls, {
  addNoiseFailure: (id) => db.prepare('UPDATE calls SET noise_failures = noise_failures + 1 WHERE id = ?').run(id),
});
