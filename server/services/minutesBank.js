// Bill in seconds. A unique row per call also reserves its trial slot on connect.
import { db } from '../db.js';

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

function setting(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
const dayMs = 86400000,
  indiaOffset = 19800000;
function dayBounds(now) {
  const day = Math.floor((now + indiaOffset) / dayMs);
  return {
    date: new Date(day * dayMs).toISOString().slice(0, 10),
    end: (day + 1) * dayMs - indiaOffset,
  };
}

export function allowance(user, now = Date.now()) {
  const today = dayBounds(now);
  const dailyLimit = setting('KIKI_DAILY_MINUTES', 30) * 60;
  const trialLimit = setting('KIKI_TRIAL_CALLS', 2);
  const trialSeconds = setting('KIKI_TRIAL_MINUTES', 5) * 60;
  const plan = db
    .prepare(
      'SELECT * FROM minute_plans WHERE user_id=? ORDER BY id DESC LIMIT 1',
    )
    .get(user.id);
  const entries = db
    .prepare(
      `SELECT m.*, c.started_at, c.ended_at FROM call_minutes m JOIN calls c ON c.id=m.call_id
    WHERE m.user_id=? ORDER BY c.id`,
    )
    .all(user.id);
  let todayUsed = 0,
    paidUsed = 0,
    trialCalls = 0,
    trialEnds = null,
    resumeSeconds = 0;
  for (const row of entries) {
    const start = Date.parse(row.started_at);
    const taken =
      row.seconds_used ??
      Math.min(
        row.seconds_limit,
        Math.max(
          0,
          Math.floor(
            ((row.ended_at ? Date.parse(row.ended_at) : now) - start) / 1000,
          ),
        ),
      );
    if (row.practice_day === today.date) todayUsed += taken;
    if (row.plan_id === null) {
      trialCalls++;
      trialEnds ??= start + setting('KIKI_TRIAL_DAYS', 7) * dayMs;
    } else if (row.plan_id === plan?.id) paidUsed += taken;
    if (!row.ended_at && now < start + row.seconds_limit * 1000)
      resumeSeconds = Math.ceil(
        (start + row.seconds_limit * 1000 - now) / 1000,
      );
  }
  const dailyLeft = Math.max(0, dailyLimit - todayUsed);
  const trialLeft = Math.max(0, trialLimit - trialCalls);
  const granted = plan
    ? db
        .prepare(
          'SELECT SUM(seconds) AS seconds FROM minute_credits WHERE plan_id=?',
        )
        .get(plan.id).seconds
    : 0;
  const balance =
    plan && now < plan.ends_at ? Math.max(0, granted - paidUsed) : 0;
  const expiry = plan?.ends_at ?? trialEnds;
  let reason = null;
  if (expiry !== null && expiry - now < 1000)
    reason = plan ? 'plan_expired' : 'trial_expired';
  else if (plan ? balance === 0 : trialLeft === 0)
    reason = plan ? 'balance_empty' : 'trial_used';
  else if (!dailyLeft) reason = 'daily_cap';
  const maxSeconds = Math.min(
    plan ? (user.preferred_minutes || 5) * 60 : trialSeconds,
    plan ? balance : trialSeconds,
    dailyLeft,
    Math.floor((Math.min(expiry ?? Infinity, today.end) - now) / 1000),
  );
  return {
    mode: plan ? 'paid' : 'trial',
    balanceSeconds: balance,
    trialCallsLeft: trialLeft,
    trialLimit,
    trialSeconds,
    expiresAt: expiry,
    dailyLimitSeconds: dailyLimit,
    todaySeconds: todayUsed,
    resetAt: today.end,
    resumeSeconds,
    reason: resumeSeconds
      ? null
      : reason || (maxSeconds < 1 ? 'daily_cap' : null),
    maxSeconds: resumeSeconds || Math.max(0, reason ? 0 : maxSeconds),
  };
}

// Called inside the transaction that creates a mentor call.
export function reserve(userId, callId, seconds, now) {
  const plan = db
    .prepare(
      'SELECT id FROM minute_plans WHERE user_id=? AND ends_at>? ORDER BY id DESC LIMIT 1',
    )
    .get(userId, now);
  db.prepare(
    'INSERT INTO call_minutes(call_id,user_id,plan_id,seconds_limit,practice_day) VALUES(?,?,?,?,?)',
  ).run(callId, userId, plan?.id ?? null, seconds, dayBounds(now).date);
}
export function settle(call) {
  const elapsed=Math.max(0,Math.floor((Date.parse(call.ended_at)-Date.parse(call.started_at))/1000));
  db.prepare('UPDATE call_minutes SET seconds_used=min(seconds_limit,?) WHERE call_id=? AND seconds_used IS NULL')
    .run(elapsed,call.id);
}

// Internal entry point for verified purchase events. No public credit endpoint.
export const grantMinutes = db.transaction(
  (userId, minutes, endsAt, reference, now = Date.now()) => {
    if (
      !Number.isSafeInteger(minutes) ||
      minutes <= 0 ||
      !Number.isSafeInteger(endsAt) ||
      !reference
    )
      throw Error('Invalid minute grant');
    const prior = db
      .prepare(
        'SELECT c.seconds,p.user_id FROM minute_credits c JOIN minute_plans p ON p.id=c.plan_id WHERE reference=?',
      )
      .get(reference);
    if (prior) {
      if (prior.user_id !== userId || prior.seconds !== minutes * 60)
        throw Error('Conflicting minute grant');
      return;
    }
    if (endsAt <= now) throw Error('Plan end must be in the future');
    let plan = db
      .prepare(
        'SELECT id FROM minute_plans WHERE user_id=? AND ends_at>? ORDER BY id DESC LIMIT 1',
      )
      .get(userId, now);
    if (plan)
      db.prepare(
        'UPDATE minute_plans SET ends_at=max(ends_at,?) WHERE id=?',
      ).run(endsAt, plan.id);
    else
      plan = {
        id: db
          .prepare('INSERT INTO minute_plans(user_id,ends_at) VALUES(?,?)')
          .run(userId, endsAt).lastInsertRowid,
      };
    db.prepare('INSERT INTO minute_credits VALUES(?,?,?)').run(
      reference,
      plan.id,
      minutes * 60,
    );
  },
);

// The limits allowance() applies, for the policies page. Read-only.
export function bankLimits() {
  return {
    dailyMinutes: setting('KIKI_DAILY_MINUTES', 30),
    trialCalls: setting('KIKI_TRIAL_CALLS', 2),
    trialMinutes: setting('KIKI_TRIAL_MINUTES', 5),
    trialDays: setting('KIKI_TRIAL_DAYS', 7),
  };
}
