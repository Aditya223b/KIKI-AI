// Bill in seconds. A unique row per call also reserves its trial slot on connect.
//
// A paid plan (minute_plans row) holds credits of two kinds:
// - plan minutes: limited per day by the plan's minutes_per_day (its daily cap); unused
//   minutes roll over to later days until the plan ends.
// - top-up minutes: no daily cap of their own; they are used once today's plan minutes are
//   spent (or after the plan balance runs out), until the plan ends.
// A top-up bought in the 7 days after the trial ends, with no plan, lives on a "topup" row
// (minutes_per_day 0) that ends with that grace window.
// Legacy plans (minutes_per_day NULL) keep the standard daily cap, KIKI_DAILY_MINUTES.
import { db } from '../db.js';
import { rules } from './policy.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS minute_plans(
    id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), ends_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS minute_plan_owner ON minute_plans(user_id,id);
  CREATE TABLE IF NOT EXISTS minute_credits(
    reference TEXT PRIMARY KEY, plan_id INTEGER NOT NULL REFERENCES minute_plans(id),
    seconds INTEGER NOT NULL CHECK(seconds>0));
  CREATE TABLE IF NOT EXISTS call_minutes(
    call_id INTEGER PRIMARY KEY REFERENCES calls(id),user_id TEXT NOT NULL REFERENCES users(id),
    plan_id INTEGER REFERENCES minute_plans(id),seconds_limit INTEGER NOT NULL,
    seconds_used INTEGER, practice_day TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS call_minutes_owner ON call_minutes(user_id,practice_day);
`);
{
  const has = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  if (!has('minute_plans', 'minutes_per_day')) db.exec('ALTER TABLE minute_plans ADD COLUMN minutes_per_day INTEGER');
  if (!has('minute_plans', 'kind')) db.exec("ALTER TABLE minute_plans ADD COLUMN kind TEXT NOT NULL DEFAULT 'plan'");
  if (!has('minute_plans', 'started_at')) db.exec('ALTER TABLE minute_plans ADD COLUMN started_at INTEGER');
  if (!has('minute_credits', 'kind')) db.exec("ALTER TABLE minute_credits ADD COLUMN kind TEXT NOT NULL DEFAULT 'plan'");
}

function setting(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
const dayMs = 86400000,
  indiaOffset = 19800000;
export const TOPUP_GRACE_MS = rules.topupGraceMs;
function dayBounds(now) {
  const day = Math.floor((now + indiaOffset) / dayMs);
  return {
    date: new Date(day * dayMs).toISOString().slice(0, 10),
    start: day * dayMs - indiaOffset,
    end: (day + 1) * dayMs - indiaOffset,
  };
}

// The limits allowance() applies, from policies.json and pricing.json's trial. An operator can
// still override them with the KIKI_* settings (for a test deployment); nothing else types them.
export function bankLimits() {
  return {
    dailyMinutes: setting('KIKI_DAILY_MINUTES', rules.trialDailyMinutes),
    trialCalls: setting('KIKI_TRIAL_CALLS', rules.trialCalls),
    trialMinutes: setting('KIKI_TRIAL_MINUTES', rules.trialMinutesPerCall),
    trialDays: setting('KIKI_TRIAL_DAYS', rules.trialDays),
  };
}

const latestPlan = (userId) => db.prepare('SELECT * FROM minute_plans WHERE user_id=? ORDER BY id DESC LIMIT 1').get(userId);
const credited = (planId, kind) =>
  db.prepare('SELECT coalesce(SUM(seconds),0) AS s FROM minute_credits WHERE plan_id=? AND kind=?').get(planId, kind).s;

export function allowance(user, now = Date.now()) {
  const limits = bankLimits();
  const today = dayBounds(now);
  const trialLimit = limits.trialCalls;
  const trialSeconds = limits.trialMinutes * 60;
  const plan = latestPlan(user.id);
  // The plan's daily cap on plan minutes. A top-up-only row has none (0).
  const cap = !plan
    ? limits.dailyMinutes * 60
    : plan.kind === 'topup'
      ? 0
      : (plan.minutes_per_day ?? limits.dailyMinutes) * 60;
  const planGranted = plan ? credited(plan.id, 'plan') : 0;
  const topupGranted = plan ? credited(plan.id, 'topup') : 0;
  const entries = db
    .prepare(
      `SELECT m.*, c.started_at, c.ended_at FROM call_minutes m JOIN calls c ON c.id=m.call_id
    WHERE m.user_id=? ORDER BY c.id`,
    )
    .all(user.id);
  let todayUsed = 0,
    planUsed = 0,
    topupUsed = 0,
    planUsedToday = 0,
    trialCalls = 0,
    trialEnds = null,
    trialEndedAt = null,
    resumeSeconds = 0;
  const usedByDay = new Map(); // every minute practised that day counts toward the cap
  for (const row of entries) {
    const start = Date.parse(row.started_at);
    const taken =
      row.seconds_used ??
      Math.min(row.seconds_limit, Math.max(0, Math.floor(((row.ended_at ? Date.parse(row.ended_at) : now) - start) / 1000)));
    if (row.practice_day === today.date) todayUsed += taken;
    const usedThatDay = usedByDay.get(row.practice_day) || 0;
    usedByDay.set(row.practice_day, usedThatDay + taken);
    if (row.plan_id === null) {
      trialCalls++;
      trialEnds ??= start + limits.trialDays * dayMs;
      if (trialCalls === trialLimit && row.ended_at) trialEndedAt = Date.parse(row.ended_at);
    } else if (row.plan_id === plan?.id) {
      // Plan minutes first, while the day is under its cap; the rest of the call comes from top-ups.
      const fromPlan = Math.min(taken, Math.max(0, Math.min(cap - usedThatDay, planGranted - planUsed)));
      planUsed += fromPlan;
      topupUsed += taken - fromPlan;
      if (row.practice_day === today.date) planUsedToday += fromPlan;
    }
    if (!row.ended_at && now < start + row.seconds_limit * 1000) resumeSeconds = Math.ceil((start + row.seconds_limit * 1000 - now) / 1000);
  }
  const live = plan && now < plan.ends_at;
  const planLeft = live ? Math.max(0, planGranted - planUsed) : 0;
  const topupLeft = live ? Math.max(0, topupGranted - topupUsed) : 0;
  const balance = planLeft + topupLeft;
  const trialLeft = Math.max(0, trialLimit - trialCalls);
  const expiry = plan?.ends_at ?? trialEnds;
  // Today's room: trial uses the standard daily cap; a plan its own cap plus top-ups.
  const dailyLeft = Math.min(Math.max(0, cap - todayUsed), plan ? planLeft : Infinity) + topupLeft;
  let reason = null;
  if (expiry !== null && expiry - now < 1000) reason = plan ? 'plan_expired' : 'trial_expired';
  else if (plan ? balance === 0 : trialLeft === 0) reason = plan ? 'balance_empty' : 'trial_used';
  else if (!dailyLeft) reason = 'daily_cap';
  // A call may run for whatever is left today: the daily cap minus today's use, plus top-ups.
  const maxSeconds = Math.min(
    plan ? Infinity : trialSeconds,
    plan ? balance : trialSeconds,
    dailyLeft,
    Math.floor((Math.min(expiry ?? Infinity, today.end) - now) / 1000),
  );
  // Plan minutes carried over from earlier days: what the cap allowed before today, unused.
  let rolledOverSeconds = null;
  if (live && plan.kind === 'plan' && plan.minutes_per_day && plan.started_at) {
    const daysBefore = Math.max(0, Math.round((today.start - dayBounds(plan.started_at).start) / dayMs));
    rolledOverSeconds = Math.max(0, Math.min(planLeft, daysBefore * cap - (planUsed - planUsedToday)));
  }
  if (!trialEndedAt && trialEnds !== null && now >= trialEnds) trialEndedAt = trialEnds;
  return {
    mode: plan ? 'paid' : 'trial',
    planKind: plan?.kind ?? null,
    balanceSeconds: balance,
    planSeconds: planLeft,
    topupSeconds: topupLeft,
    minutesPerDay: plan && plan.kind !== 'topup' ? cap / 60 : null,
    rolledOverSeconds,
    trialCallsLeft: trialLeft,
    trialLimit,
    trialSeconds,
    trialEndedAt,
    expiresAt: expiry,
    dailyLimitSeconds: cap,
    todaySeconds: todayUsed,
    resetAt: today.end,
    resumeSeconds,
    reason: resumeSeconds ? null : reason || (maxSeconds < 1 ? 'daily_cap' : null),
    maxSeconds: resumeSeconds || Math.max(0, reason ? 0 : maxSeconds),
  };
}

// Whether a top-up can be bought now, and when its minutes would end: while a plan is
// active (with the plan), or within 7 days of the trial ending (until that window closes).
export function topupWindow(user, now = Date.now()) {
  const plan = db.prepare('SELECT * FROM minute_plans WHERE user_id=? AND ends_at>? ORDER BY id DESC LIMIT 1').get(user.id, now);
  if (plan && plan.kind === 'plan') return { allowed: true, endsAt: plan.ends_at, reason: 'plan' };
  const ever = db.prepare("SELECT 1 FROM minute_plans WHERE user_id=? AND kind='plan'").get(user.id);
  const ended = allowance(user, now).trialEndedAt;
  if (!ever && ended && now >= ended && now < ended + TOPUP_GRACE_MS)
    return { allowed: true, endsAt: ended + TOPUP_GRACE_MS, reason: 'trial_grace' };
  return { allowed: false, endsAt: null, reason: null };
}

// Called inside the transaction that creates a mentor call.
export function reserve(userId, callId, seconds, now) {
  const plan = db.prepare('SELECT id FROM minute_plans WHERE user_id=? AND ends_at>? ORDER BY id DESC LIMIT 1').get(userId, now);
  db.prepare('INSERT INTO call_minutes(call_id,user_id,plan_id,seconds_limit,practice_day) VALUES(?,?,?,?,?)').run(
    callId,
    userId,
    plan?.id ?? null,
    seconds,
    dayBounds(now).date,
  );
}
export function settle(call, { free = false } = {}) {
  const elapsed = free ? 0 : Math.max(0, Math.floor((Date.parse(call.ended_at) - Date.parse(call.started_at)) / 1000));
  db.prepare('UPDATE call_minutes SET seconds_used=min(seconds_limit,?) WHERE call_id=? AND seconds_used IS NULL').run(elapsed, call.id);
}

// Internal entry point for verified purchase events. No public credit endpoint.
// Credits once per reference. A plan sets the daily cap and extends the expiry; a top-up
// only adds minutes to the active plan (or opens a grace-window row ending at endsAt).
export const grantMinutes = db.transaction((userId, minutes, endsAt, reference, now = Date.now(), { minutesPerDay = null, kind = 'plan' } = {}) => {
  if (!Number.isSafeInteger(minutes) || minutes <= 0 || !Number.isSafeInteger(endsAt) || !reference) throw Error('Invalid minute grant');
  if (!['plan', 'topup'].includes(kind) || (minutesPerDay !== null && !(Number.isSafeInteger(minutesPerDay) && minutesPerDay > 0)))
    throw Error('Invalid minute grant');
  const prior = db
    .prepare('SELECT c.seconds,p.user_id FROM minute_credits c JOIN minute_plans p ON p.id=c.plan_id WHERE reference=?')
    .get(reference);
  if (prior) {
    if (prior.user_id !== userId || prior.seconds !== minutes * 60) throw Error('Conflicting minute grant');
    return;
  }
  if (endsAt <= now) throw Error('Plan end must be in the future');
  let plan = db.prepare('SELECT * FROM minute_plans WHERE user_id=? AND ends_at>? ORDER BY id DESC LIMIT 1').get(userId, now);
  if (kind === 'topup') {
    if (!plan)
      plan = {
        id: db
          .prepare("INSERT INTO minute_plans(user_id,ends_at,minutes_per_day,kind,started_at) VALUES(?,?,0,'topup',?)")
          .run(userId, endsAt, now).lastInsertRowid,
      };
  } else if (plan) {
    // A new plan on top of an active one keeps the rolled-over balance and sets the new cap.
    db.prepare(
      `UPDATE minute_plans SET ends_at=max(ends_at,?), minutes_per_day=?, kind='plan',
       started_at=CASE WHEN kind='topup' OR started_at IS NULL THEN ? ELSE started_at END WHERE id=?`,
    ).run(endsAt, minutesPerDay ?? (plan.kind === 'topup' ? null : plan.minutes_per_day), now, plan.id);
  } else
    plan = {
      id: db
        .prepare("INSERT INTO minute_plans(user_id,ends_at,minutes_per_day,kind,started_at) VALUES(?,?,?,'plan',?)")
        .run(userId, endsAt, minutesPerDay, now).lastInsertRowid,
    };
  db.prepare('INSERT INTO minute_credits(reference,plan_id,seconds,kind) VALUES(?,?,?,?)').run(reference, plan.id, minutes * 60, kind);
});

// "Minutes left", the one number the WhatsApp recap, the call page and /me all show:
// the trial's remaining calls × minutes per call, or the plan's plan + top-up balance.
export const leftSeconds = (bank) => (bank.mode === 'trial' ? bank.trialCallsLeft * bank.trialSeconds : bank.balanceSeconds);
export const wholeMinutes = (seconds) => Math.floor(seconds / 60);
export function minutesLeft(user, now = Date.now()) {
  const bank = allowance(user, now);
  const seconds = leftSeconds(bank);
  return { seconds, minutes: wholeMinutes(seconds), mode: bank.mode, reason: bank.reason };
}
