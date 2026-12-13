// What Kiki sells, priced on the server from config/pricing.json. Learners buy practice up to
// their deadline (prepaid, one-time, no autopay). Prices are never taken from the browser:
// checkout asks offerFor() at order time and stores the quote on the order.
import { readFileSync } from 'node:fs';

export const pricing = JSON.parse(readFileSync(new URL('../config/pricing.json', import.meta.url), 'utf8'));

const dayMs = 86400000;
const indiaDate = (t) => new Date(t + 19800000).toISOString().slice(0, 10);
const startOfIndiaDay = (date) => Date.parse(date + 'T00:00:00+05:30');

// Every sellable id → its label, new and legacy (receipts and old orders use these).
const LABELS = { goal: 'Goal plan' };
for (const [key, entry] of Object.entries(pricing)) if (entry.label) LABELS[entry.id || key] = entry.label;
export const planLabel = (id) => LABELS[id] || id;

// Days from today (India) to the learner's deadline, or null without one.
export function daysToDeadline(user, now = Date.now()) {
  if (!user.deadline_date) return null;
  return Math.round((Date.parse(user.deadline_date) - Date.parse(indiaDate(now))) / dayMs);
}

/**
 * The plans on offer for this learner now.
 * With a deadline today or later: the deadline and intensive plans, days clamped to
 * [minDays, maxDays], ending at the end of the deadline day (or of today + days if clamped).
 * With no deadline, or one that has passed: the 30-day plan, plus intensive for 30 days.
 */
export function quotePlans(user, now = Date.now()) {
  const today = indiaDate(now);
  const raw = daysToDeadline(user, now);
  const hasDeadline = raw !== null && raw >= 0;
  const endAfter = (days) => startOfIndiaDay(today) + (days + 1) * dayMs; // end of the day `days` from today
  const plan = (cfg, days) => ({
    id: cfg.id,
    label: cfg.label,
    days,
    minutesPerDay: cfg.minutesPerDay,
    perDayInr: cfg.perDayInr ?? Math.round((cfg.priceInr / days) * 10) / 10,
    priceInr: cfg.priceInr ?? days * cfg.perDayInr,
    minutes: days * cfg.minutesPerDay,
    expiresAt: endAfter(days),
    lastDay: indiaDate(endAfter(days) - 1),
  });
  const clamp = (cfg, days) => Math.min(cfg.maxDays, Math.max(cfg.minDays, days));
  let plans, recommended;
  if (hasDeadline) {
    plans = [plan(pricing.deadline, clamp(pricing.deadline, raw)), plan(pricing.intensive, clamp(pricing.intensive, raw))];
    recommended = raw <= 7 && user.preferred_minutes === 15 ? pricing.intensive.id : pricing.deadline.id;
  } else {
    plans = [plan(pricing.noDeadline, pricing.noDeadline.days), plan(pricing.intensive, clamp(pricing.intensive, pricing.noDeadline.days))];
    recommended = pricing.noDeadline.id;
  }
  return {
    today,
    deadline: hasDeadline ? user.deadline_date : null,
    daysToDeadline: raw,
    recommended,
    plans,
    topup: { id: pricing.topup.id, label: pricing.topup.label, priceInr: pricing.topup.priceInr, minutes: pricing.topup.minutes },
  };
}

// The old packs, priced as before, for anyone who opens an old checkout link.
function legacyOffer(user, id, now, bank) {
  const key = Object.keys(pricing).find((k) => pricing[k].legacy && (pricing[k].id || k) === id);
  if (!key) return null;
  const entry = pricing[key];
  const active = bank.mode === 'paid' && bank.expiresAt > now;
  if (entry.id === 'topup') {
    if (!active) return null;
    return { id, label: entry.label, amount: entry.rupees * 100, minutes: entry.minutes, endsAt: bank.expiresAt, kind: 'topup', minutesPerDay: null, days: null };
  }
  const left = daysToDeadline(user, now);
  const days = key === 'goal' ? Math.max(1, left ?? user.plan_length_days ?? 7) : entry.days;
  return {
    id,
    label: key === 'goal' ? days + '-day goal plan' : entry.label,
    amount: entry.rupees * 100,
    minutes: entry.minutes ?? days * entry.minutesPerDay,
    endsAt: Math.max(active ? bank.expiresAt : 0, now + days * dayMs),
    kind: 'plan',
    minutesPerDay: null, // legacy packs keep the standard daily cap
    days,
  };
}

// What checkout shows: the current plans, the top-up when allowed, and a legacy pack only
// when someone asks for it by id.
export function offers(user, now, bank, topupWindow, asked) {
  const q = quotePlans(user, now);
  const list = q.plans.map((p) => ({
    id: p.id,
    label: p.label,
    amount: p.priceInr * 100,
    minutes: p.minutes,
    minutesPerDay: p.minutesPerDay,
    days: p.days,
    endsAt: p.expiresAt,
    kind: 'plan',
    recommended: p.id === q.recommended,
  }));
  if (topupWindow.allowed)
    list.push({ ...q.topup, amount: q.topup.priceInr * 100, priceInr: undefined, endsAt: topupWindow.endsAt, kind: 'topup', minutesPerDay: null, days: null });
  if (asked && !list.some((o) => o.id === asked)) {
    const legacy = legacyOffer(user, asked, now, bank);
    if (legacy) list.push(legacy);
  }
  return list;
}
