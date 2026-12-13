// "Delete my data" and the public policies text.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { db } from '../db.js';
import { bankLimits } from './minutesBank.js';
import { QUIET_START, QUIET_END } from './whatsappJourney.js';
import { pricing } from './quotes.js';
import { TOPUP_GRACE_MS } from './minutesBank.js';

db.exec(`CREATE TABLE IF NOT EXISTS payments_anonymised (
  id TEXT PRIMARY KEY, amount INTEGER NOT NULL, created_at INTEGER NOT NULL, provider_ref TEXT
)`);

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
  if (exists('payments')) {
    db.prepare(
      `INSERT OR IGNORE INTO payments_anonymised(id,amount,created_at,provider_ref)
       SELECT id,amount,created_at,provider_ref FROM payments WHERE user_id=? AND status='paid'`,
    ).run(id);
    db.prepare('DELETE FROM payments WHERE user_id=?').run(id);
  }
  for (const table of ['plans', 'messages', 'memory_facts', 'memory_graphs', 'learner_phrases', 'learner_patterns',
    'memory_forgotten', 'words', 'calls', 'mentor_sessions'])
    run(table, `DELETE FROM ${table} WHERE user_id=?`, id);
  for (const table of ['login_sessions', 'login_attempts', 'wa_outbox', 'wa_links', 'wa_journey', 'wa_learners', 'enrollments'])
    run(table, `DELETE FROM ${table} WHERE learner=?`, id);
  for (const phone of phones) {
    run('outbound_notes', 'DELETE FROM outbound_notes WHERE phone=?', phone);
    run('login_attempts', 'DELETE FROM login_attempts WHERE phone=?', phone);
    run('login_link_requests', 'DELETE FROM login_link_requests WHERE phone=?', phoneDigest(phone));
  }
  return db.prepare('DELETE FROM users WHERE id=?').run(id).changes > 0;
});

const source = JSON.parse(readFileSync(new URL('../config/policies.json', import.meta.url), 'utf8'));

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
    quietStart: QUIET_START,
    quietEnd: QUIET_END,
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
    topupGraceDays: TOPUP_GRACE_MS / 86400000,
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
