// The one place rule numbers are read from: config/policies.json (and config/pricing.json for
// prices and the trial). Code imports `rules`; the /policies page fills its text from the same file.
import { readFileSync } from 'node:fs';

const read = (name) => JSON.parse(readFileSync(new URL('../config/' + name, import.meta.url), 'utf8'));
export const policySource = read('policies.json');
export const pricingSource = read('pricing.json');

const n = policySource.numbers;
const minute = 60000,
  hour = 60 * minute,
  day = 24 * hour;

export const rules = Object.freeze({
  ...n,
  trialCalls: pricingSource.trial.calls,
  trialMinutesPerCall: pricingSource.trial.minutesPerCall,
  otpValidMs: n.otpValidMinutes * minute,
  otpLockMs: n.otpLockMinutes * minute,
  linkValidMs: n.linkValidMinutes * minute,
  sessionMs: n.sessionDays * day,
  trialMs: n.trialDays * day,
  topupGraceMs: n.topupGraceDays * day,
  unpaidReminderMs: n.unpaidReminderHours * hour,
  missedCallAfterMs: n.missedCallAfterMinutes * minute,
  requestedWindowMs: n.requestedSendWindowMinutes * minute,
  partOfDay: Object.freeze({ ...policySource.partOfDay }),
  renewalBeforeMs: n.renewalDaysBefore * day,
  transcriptMs: n.transcriptDays * day,
  refundMs: n.refundDays * day,
  unpromptedPriority: Object.freeze([...policySource.unpromptedPriority]),
  draftNumbers: Object.freeze([...(policySource.draftNumbers || [])]),
});
