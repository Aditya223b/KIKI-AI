// The learner dashboard (/me): everything about one signed-in learner, in sections that are
// built independently. A section that throws or times out comes back as { ok:false } and the
// others are unaffected. Fields with no source are null; nothing is made up.
import { lastCard,cardSvg } from './journeyCard.js';
import { db } from '../db.js';
import { allowance, topupWindow, leftSeconds, wholeMinutes } from './minutesBank.js';
import { latestProgress, readPlan } from './mentorPlan.js';
import { memoryView } from './learnerMemory.js';
import { journeySettings } from './whatsappJourney.js';
import { quotePlans, planLabel } from './quotes.js';
import { SCORE_KEYS } from './callScores.js';

const dayMs = 86400000;
const indiaDate = (t) => new Date(t + 19800000).toISOString().slice(0, 10);
const daysUntil = (date, now) => (date ? Math.round((Date.parse(date) - Date.parse(indiaDate(now))) / dayMs) : null);
const mins = (seconds) => wholeMinutes(seconds || 0);

// Swappable in tests, so a failing dependency can be simulated.
export const sources = { allowance, latestProgress, readPlan, memoryView, journeySettings, quotePlans };

function lastPaidPack(userId) {
  return db
    .prepare("SELECT option FROM payments WHERE user_id=? AND status='paid' AND kind!='topup' AND option NOT IN ('topup','topup20') ORDER BY created_at DESC LIMIT 1")
    .get(userId)?.option;
}

function status(user, now) {
  const bank = sources.allowance(user, now);
  const pack = bank.mode === 'paid' ? lastPaidPack(user.id) : null;
  const journey=lastCard(user.id);
  const partner = user.source_code && db.prepare('SELECT code FROM partners WHERE code=?').get(user.source_code);
  return {
    journey: journey ? {
      image:'data:image/svg+xml;base64,'+Buffer.from(cardSvg(journey)).toString('base64'),
      description:[journey.headline,journey.passed.length+' of '+journey.steps.length+' milestones',journey.win,'Next stop: '+journey.next].filter(Boolean).join('. ')
    } : null,
    name: user.name || null,
    signedUpAt: user.adult_at || user.created_at || null,
    partnerCode: partner?.code || null,
    planName: bank.mode === 'trial' || bank.planKind === 'topup' ? 'Free trial' : pack ? planLabel(pack) : null,
    goal: user.goal_text || null,
    goalCategory: user.goal_category || null,
    moment: user.moment_text || null,
    deadline: user.deadline_date || null,
    daysLeft: daysUntil(user.deadline_date, now),
    comfortLanguage: user.comfort_language || null,
  };
}

function minutes(user, now) {
  const bank = sources.allowance(user, now);
  const used = db
    .prepare(
      `SELECT coalesce(sum(m.seconds_used),0) seconds, count(c.ended_at) calls
       FROM call_minutes m JOIN calls c ON c.id=m.call_id WHERE m.user_id=?`,
    )
    .get(user.id);
  const trial = bank.mode === 'trial';
  return {
    left: mins(leftSeconds(bank)), // the same number as the WhatsApp recap and the call page
    usedTotal: mins(used.seconds),
    rolledOver: bank.rolledOverSeconds == null ? null : mins(bank.rolledOverSeconds), // null: trial or legacy pack
    topupLeft: trial ? null : mins(bank.topupSeconds),
    dailyCap: bank.minutesPerDay ?? mins(bank.dailyLimitSeconds),
    usedToday: mins(bank.todaySeconds),
    packExpiresAt: trial ? null : bank.expiresAt,
    callsTaken: used.calls,
    trial: trial ? { callsLeft: bank.trialCallsLeft, minutesLeft: mins(bank.trialCallsLeft * bank.trialSeconds), endsAt: bank.expiresAt } : null,
    canPractise: !bank.reason,
    reason: bank.reason,
    resetAt: bank.resetAt,
  };
}

async function plan(user, now) {
  const progress = sources.latestProgress(user);
  if (!progress) return null; // the plan is written after the first call
  const token = progress.planUrl.split('/').pop();
  const full = await sources.readPlan(token);
  if (!full) return null;
  const start = db.prepare('SELECT created_at FROM plans WHERE user_id=?').get(user.id).created_at;
  const today = Math.max(1, Math.round((Date.parse(indiaDate(now)) - Date.parse(indiaDate(Date.parse(start)))) / dayMs) + 1);
  const card=lastCard(user.id);
  if(card) return {
    steps:card.steps.map(title=>({title,passed:card.passed.includes(title)})),
    next:card.next,summary:user.goal_text,recommendedMinutes:full.plan.recommendedMinutes,
    byDeadline:card.finish,planUrl:progress.planUrl
  };
  const milestones = full.plan.milestones;
  const byWeek = new Map();
  for (const m of milestones) {
    const week = Math.ceil(m.day / 7);
    if (!byWeek.has(week)) byWeek.set(week, []);
    byWeek.get(week).push({ day: m.day, title: m.title, practised: Boolean(m.practised) });
  }
  const currentWeek = Math.ceil(today / 7);
  const next = milestones.find((m) => m.day >= today && !m.practised) || milestones.find((m) => m.day >= today) || null;
  return {
    summary: full.plan.summary || null,
    weeks: [...byWeek].map(([week, missions]) => ({ week, theme: missions[0].title, missions, current: week === currentWeek })),
    todayMission: next ? { day: next.day, title: next.title, today: next.day === today } : null,
    byDeadline: milestones.at(-1)?.title || null,
    recommendedMinutes: full.plan.recommendedMinutes ?? null,
    day: today,
    planUrl: progress.planUrl,
  };
}

function progress(user) {
  const rows = db.prepare('SELECT s.*, c.ended_at FROM call_scores s JOIN calls c ON c.id=s.call_id WHERE s.user_id=? ORDER BY s.call_id').all(user.id);
  const pick = (r) => Object.fromEntries(SCORE_KEYS.map((k) => [k, r[k]]));
  const calls = db
    .prepare(
      `SELECT c.id, c.started_at, c.ended_at, s.win, s.new_phrase, r.phrases_json
       FROM calls c JOIN mentor_calls m ON m.call_id=c.id
       LEFT JOIN call_scores s ON s.call_id=c.id LEFT JOIN recaps r ON r.call_id=c.id
       WHERE c.user_id=? AND c.ended_at IS NOT NULL ORDER BY c.id DESC LIMIT 10`,
    )
    .all(user.id)
    .map((c) => {
      let recap = null;
      try {
        recap = c.phrases_json ? JSON.parse(c.phrases_json) : null;
      } catch {
        /* an unreadable recap only loses its phrase */
      }
      return {
        date: indiaDate(Date.parse(c.ended_at)),
        minutes: Math.round(Math.max(0, Date.parse(c.ended_at) - Date.parse(c.started_at)) / 6000) / 10,
        win: c.win || null,
        newPhrase: c.new_phrase || recap?.unlocked?.[0] || null,
      };
    });
  return {
    scores: rows.length ? pick(rows.at(-1)) : null,
    scoreHistory: rows.map((r) => ({ date: indiaDate(Date.parse(r.ended_at)), ...pick(r) })),
    calls,
  };
}

const receiptsFor = (userId) =>
  db
    .prepare("SELECT * FROM payments WHERE user_id=? AND status IN ('paid','cancelled','failed') ORDER BY created_at DESC LIMIT 20")
    .all(userId)
    .map((p) => ({
      date: indiaDate(p.created_at),
      pack: planLabel(p.option),
      amountInr: p.amount / 100,
      minutes: p.minutes,
      status: p.status,
      paymentId: p.provider_ref || p.id,
    }));

// Offers appear only after the first call. The recommended plan leads; the other plan and
// the top-up (when it can be bought and is useful now) follow.
function payments(user, now) {
  const bank = sources.allowance(user, now);
  const firstCallDone = Boolean(db.prepare('SELECT 1 FROM calls c JOIN mentor_calls m ON m.call_id=c.id WHERE c.user_id=? AND c.ended_at IS NOT NULL').get(user.id));
  const active = bank.mode === 'paid' && bank.planKind === 'plan' && bank.expiresAt > now;
  const token = db.prepare('SELECT page_token FROM plans WHERE user_id=?').get(user.id)?.page_token;
  const q = sources.quotePlans(user, now);
  const window = topupWindow(user, now);
  const recommended = q.plans.find((p) => p.id === q.recommended);
  return {
    firstCallDone,
    trial: bank.mode === 'trial' || bank.planKind === 'topup' ? { callsLeft: bank.trialCallsLeft } : null,
    deadline: q.deadline,
    goalCategory: user.goal_category || null,
    recommended: firstCallDone ? recommended : null,
    other: firstCallDone ? q.plans.find((p) => p !== recommended) : null,
    topup: { ...q.topup, allowed: window.allowed, show: firstCallDone && window.allowed && (active || Boolean(bank.reason)) },
    active: active
      ? {
          plan: planLabel(lastPaidPack(user.id)),
          minutesLeft: mins(bank.balanceSeconds),
          topupMinutesLeft: mins(bank.topupSeconds),
          minutesPerDay: bank.minutesPerDay,
          endsOn: indiaDate(bank.expiresAt - 1),
          expiresAt: bank.expiresAt,
        }
      : null,
    receipts: receiptsFor(user.id),
    checkoutUrl: token ? '/u/' + token + '/pay' : null,
  };
}

function settings(user) {
  const j = sources.journeySettings(user.id);
  return {
    dailyCallTime: j?.dailyTime ?? user.call_time ?? null,
    quietStart: j?.quietStart ?? null,
    quietEnd: j?.quietEnd ?? null,
    paused: j ? j.paused : null,
    comfortLanguage: user.comfort_language || null,
    reminders: Boolean(j), // false: this learner has no WhatsApp reminders to configure
  };
}

const TIMEOUT = 5000;
async function section(name, build) {
  let timer;
  try {
    const data = await Promise.race([
      Promise.resolve().then(build),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT);
      }),
    ]);
    return { ok: true, data };
  } catch (e) {
    console.warn(`[dashboard] ${name} unavailable: ${String(e?.message || e).slice(0, 160)}`);
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export const SECTIONS = ['status', 'minutes', 'plan', 'progress', 'payments', 'settings', 'memory'];

// `wanted` limits the sections built (the page asks for the slower plan on its own).
export async function buildDashboard(user, now = Date.now(), wanted = SECTIONS) {
  const builders = {
    status: () => status(user, now),
    minutes: () => minutes(user, now),
    plan: () => plan(user, now),
    progress: () => progress(user),
    payments: () => payments(user, now),
    settings: () => settings(user),
    memory: () => sources.memoryView(user.id),
  };
  const names = SECTIONS.filter((n) => wanted.includes(n));
  const results = await Promise.all(names.map((n) => section(n, builders[n])));
  return Object.fromEntries(names.map((n, i) => [n, results[i]]));
}
