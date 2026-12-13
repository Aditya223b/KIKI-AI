// The packs on sale, straight from config/pricing.json, and which one fits a learner's plan.
import { readFileSync } from 'node:fs';

export const pricing = JSON.parse(readFileSync(new URL('../config/pricing.json', import.meta.url), 'utf8'));

const labels = { goal: 'Goal plan' };
export const packLabel = (id) => labels[id] || pricing[id]?.label || id;

export function packList() {
  return Object.entries(pricing).map(([id, p]) => ({
    id,
    label: packLabel(id),
    priceInr: p.rupees,
    minutes: p.minutes ?? null, // the goal plan has minutesPerDay × its days instead
    minutesPerDay: p.minutesPerDay ?? (p.minutes && p.days ? Math.round(p.minutes / p.days) : null),
    validityDays: p.days ?? null, // goal plan: until the learner's date; top-up: while a pack is active
    topup: id === 'topup',
  }));
}

// The smallest fixed pack that covers the plan: recommendedMinutes a day for the days left.
export function recommendedPack(recommendedMinutes, days) {
  if (!Number.isFinite(recommendedMinutes) || !Number.isFinite(days) || days < 1) return null;
  const need = recommendedMinutes * days;
  const fixed = Object.entries(pricing)
    .filter(([id, p]) => id !== 'topup' && id !== 'goal' && p.days && p.minutes)
    .sort((a, b) => a[1].days - b[1].days);
  const fit = fixed.find(([, p]) => p.days >= days && p.minutes >= need) || fixed.at(-1);
  return fit ? fit[0] : null;
}
