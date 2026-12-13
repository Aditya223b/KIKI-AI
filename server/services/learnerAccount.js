// "Delete my data" and the public policies text.
import { createHash } from 'node:crypto';
import { db } from '../db.js';
import { bankLimits } from './minutesBank.js';
import { pricing } from './quotes.js';
import { policySource as source } from './policy.js';

db.exec(`CREATE TABLE IF NOT EXISTS payments_anonymised (
  id TEXT PRIMARY KEY, amount INTEGER NOT NULL, created_at INTEGER NOT NULL, provider_ref TEXT
);
-- The WhatsApp worker keeps its own small database (learner_chat, peer_alias, handled).
-- A deleted learner's id waits here until the worker has wiped those rows too.
CREATE TABLE IF NOT EXISTS wa_forget (
  id INTEGER PRIMARY KEY, learner TEXT NOT NULL, created INTEGER NOT NULL, available INTEGER NOT NULL, lease TEXT
)`);
// Tables that hold no one's data, or that this file handles by hand below.
const NOT_PERSONAL = new Set(['users', 'payments_anonymised', 'wa_forget', 'llm_usage', 'tts_usage', 'app_secrets', 'partners']);
const columns = (table) => db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);

const exists = (table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
const run = (table, sql, ...args) => exists(table) && db.prepare(sql).run(...args);
export const phoneDigest = (phone) => createHash('sha256').update('kiki-phone:' + phone).digest('hex');

// Removes every row about one learner in one transaction. Paid payments survive only as
// anonymous rows (amount, date, payment id).
export const deleteLearner = db.transaction((id) => {
  const phones = exists('enrollments') ? db.prepare('SELECT phone FROM enrollments WHERE learner=?').all(id).map((r) => r.phone) : [];
  const callIds = 'SELECT id FROM calls WHERE user_id=?';
  for (const table of ['recaps', 'mentor_turns', 'mentor_calls', 'call_minutes', 'call_scores'])
    run(table, `DELETE FROM ${table} WHERE call_id IN (${callIds})`, id);
  run('call_minutes', 'DELETE FROM call_minutes WHERE user_id=?', id);
  run('call_scores', 'DELETE FROM call_scores WHERE user_id=?', id);
  run('minute_credits', 'DELETE FROM minute_credits WHERE plan_id IN (SELECT id FROM minute_plans WHERE user_id=?)', id);
  run('minute_plans', 'DELETE FROM minute_plans WHERE user_id=?', id);
  run('safety_events', 'DELETE FROM safety_events WHERE user_id=?', id);
  if (exists('payments')) {
    run('payment_events', 'DELETE FROM payment_events WHERE order_id IN (SELECT id FROM payments WHERE user_id=?)', id);
    run('refunds', 'DELETE FROM refunds WHERE user_id=?', id);
    db.prepare(
      `INSERT OR IGNORE INTO payments_anonymised(id,amount,created_at,provider_ref)
       SELECT id,amount,created_at,provider_ref FROM payments WHERE user_id=? AND status IN ('paid','refunded')`,
    ).run(id);
    db.prepare('DELETE FROM payments WHERE user_id=?').run(id);
  }
  for (const table of ['plans', 'messages', 'memory_facts', 'memory_graphs', 'learner_phrases', 'learner_patterns',
    'memory_forgotten', 'words', 'calls', 'mentor_sessions'])
    run(table, `DELETE FROM ${table} WHERE user_id=?`, id);
  for (const table of ['login_sessions', 'login_attempts', 'wa_outbox', 'wa_links', 'wa_journey', 'wa_learners', 'outbound_log', 'enrollments'])
    run(table, `DELETE FROM ${table} WHERE learner=?`, id);
  // Every other table, including ones added later: any row keyed by this learner goes.
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    if (NOT_PERSONAL.has(name)) continue;
    const cols = columns(name);
    for (const col of ['user_id', 'learner']) if (cols.includes(col)) db.prepare(`DELETE FROM "${name}" WHERE "${col}"=?`).run(id);
  }
  if (phones.length) db.prepare('INSERT INTO wa_forget(learner,created,available) VALUES(?,?,?)').run(id, Date.now(), Date.now());
  for (const phone of phones) {
    run('outbound_notes', 'DELETE FROM outbound_notes WHERE phone=?', phone);
    run('login_attempts', 'DELETE FROM login_attempts WHERE phone=?', phone);
    run('otp_locks', 'DELETE FROM otp_locks WHERE phone=?', phone);
    run('login_link_requests', 'DELETE FROM login_link_requests WHERE phone=?', phoneDigest(phone));
  }
  return db.prepare('DELETE FROM users WHERE id=?').run(id).changes > 0;
});


// "Download my data": everything Kiki keeps about the learner, as one JSON file. The memory map
// comes from the caller (routes/mentor.js) so this file stays free of the memory pipeline.
export function exportLearner(id, memoryMap) {
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(id);
  if (!user) return null;
  const rows = (table, sql, ...args) => (exists(table) ? db.prepare(sql).all(...args) : []);
  const journey = exists('wa_journey') ? db.prepare('SELECT daily_time,quiet_start,quiet_end,paused FROM wa_journey WHERE learner=?').get(id) : null;
  return {
    exportedAt: new Date().toISOString(),
    profile: {
      name: user.name, comfortLanguage: user.comfort_language, motherTongue: user.mother_tongue, targetLanguage: user.target_lang,
      callOnboarding: user.call_profile ? JSON.parse(user.call_profile) : null,
      goal: user.goal_text || user.goal, goalCategory: user.goal_category, deadline: user.deadline_date, planLengthDays: user.plan_length_days,
      callTime: user.call_time, adultConfirmedAt: user.adult_at, joinedAt: user.created_at,
      whatsapp: journey ? { dailyTime: journey.daily_time, quietStart: journey.quiet_start, quietEnd: journey.quiet_end, paused: Boolean(journey.paused) } : null,
    },
    memoryMap,
    journeyCards: rows('journey_cards','SELECT snapshot FROM journey_cards WHERE user_id=? ORDER BY call_id',id).map(r=>JSON.parse(r.snapshot)),
    scores: rows('call_scores', 'SELECT call_id AS callId,fluency,grammar,vocabulary,pronunciation,confidence,win,new_phrase AS newPhrase,created_at AS at FROM call_scores WHERE user_id=? ORDER BY call_id', id),
    calls: rows(
      'calls',
      `SELECT c.id,c.started_at AS startedAt,c.ended_at AS endedAt,
        CASE WHEN m.seconds_used IS NULL THEN NULL ELSE round(m.seconds_used/60.0,1) END AS minutesUsed
       FROM calls c LEFT JOIN call_minutes m ON m.call_id=c.id WHERE c.user_id=? ORDER BY c.id`,
      id,
    ),
    payments: rows(
      'payments',
      `SELECT id,option AS plan,amount/100.0 AS rupees,minutes,status,mode,created_at AS orderedAt,paid_at AS paidAt,refunded_at AS refundedAt
       FROM payments WHERE user_id=? ORDER BY created_at`,
      id,
    ),
  };
}

// The policies with every {number} filled in: from policies.json, and the live limits the
// minutes bank and reminders use, so the page never disagrees with billing.
export function policies() {
  const bank = bankLimits();
  const numbers = {
    ...source.numbers,
    trialCalls: bank.trialCalls,
    trialMinutes: bank.trialMinutes,
    trialTotalMinutes: bank.trialCalls * bank.trialMinutes,
    trialDays: bank.trialDays,
    dailyCapMinutes: bank.dailyMinutes,
    deadlinePerDay: pricing.deadline.perDayInr,
    deadlineMinutesPerDay: pricing.deadline.minutesPerDay,
    intensivePerDay: pricing.intensive.perDayInr,
    intensiveMinutesPerDay: pricing.intensive.minutesPerDay,
    minDays: pricing.deadline.minDays,
    maxDays: pricing.deadline.maxDays,
    month30Price: pricing.noDeadline.priceInr,
    month30Days: pricing.noDeadline.days,
    topupPrice: pricing.topup.priceInr,
    topupMinutes: pricing.topup.minutes,
  };
  const fill = (text) => text.replace(/\{(\w+)\}/g, (m, key) => (key in numbers ? String(numbers[key]) : m));
  return {
    updated: source.updated,
    sections: source.sections.map((s) => ({
      id: s.id,
      title: s.title,
      items: s.items.map((i) => ({ text: fill(i.text), draft: Boolean(i.draft) })),
    })),
  };
}
