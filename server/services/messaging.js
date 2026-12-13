// WhatsApp messaging rules for English-coaching learners.
//
// - canSendUnprompted(learner, kind, now) is the one gate for every message the learner didn't
//   ask for: never while paused, never in quiet hours, at most unpromptedPerDay a day (India
//   time). A time the learner asked for, and replies to their own messages, skip it.
// - planUnprompted(now) picks, per learner and day, the highest-priority message that is due
//   (policies.json's unpromptedPriority) and sends only that one.
// - readCommand(text, now) reads "call me at 6", "kal shaam", "baad mein", "band karo"… in
//   English, Hindi and Hinglish, typed or from a voice-note transcript.
// - Every outbound message is logged in outbound_log (kind, sent_at, reason).
import { db, users } from '../db.js';
import { rules } from './policy.js';
import { allowance } from './minutesBank.js';
import { quotePlans, pricing } from './quotes.js';
import { link, linkLifetime } from './callLink.js';

db.exec(`CREATE TABLE IF NOT EXISTS outbound_log (
  id INTEGER PRIMARY KEY, learner TEXT NOT NULL, kind TEXT NOT NULL, sent_at INTEGER NOT NULL,
  reason TEXT NOT NULL, unprompted INTEGER NOT NULL DEFAULT 0, ref TEXT, status TEXT NOT NULL DEFAULT 'queued',
  india_day TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS outbound_log_learner ON outbound_log(learner, india_day);`);

const minute = 60000, hour = 60 * minute, day = 24 * hour, indiaOffset = 5.5 * hour;
export const indiaDate = (now) => new Date(now + indiaOffset).toISOString().slice(0, 10);
export const indiaClock = (now) => new Date(now + indiaOffset).toISOString().slice(11, 16);
export const atIndia = (date, clock) => Date.parse(date + 'T' + clock + ':00+05:30');

// True when clock (HH:MM) falls in the quiet window; the window may wrap past midnight.
export function inQuietHours(clock, start = rules.quietStart, end = rules.quietEnd) {
  if (!start || !end || start === end) return false;
  return start < end ? clock >= start && clock < end : clock >= start || clock < end;
}

// ---- The log ----
export function logOutbound(learner, kind, reason, { unprompted = false, ref = null, status = 'queued', now = Date.now() } = {}) {
  if (!learner) return;
  db.prepare('INSERT INTO outbound_log(learner,kind,sent_at,reason,unprompted,ref,status,india_day) VALUES(?,?,?,?,?,?,?,?)')
    .run(learner, kind, now, reason, unprompted ? 1 : 0, ref, status, indiaDate(now));
}
const sentBefore = (learner, kind, ref) =>
  Boolean(db.prepare("SELECT 1 FROM outbound_log WHERE learner=? AND kind=? AND ref IS ? AND status='queued'").get(learner, kind, ref));
const loggedToday = (learner, kind, status, reason, now) =>
  Boolean(db.prepare('SELECT 1 FROM outbound_log WHERE learner=? AND kind=? AND status=? AND reason=? AND india_day=?')
    .get(learner, kind, status, reason, indiaDate(now)));
export const unpromptedToday = (learner, now) =>
  db.prepare("SELECT count(*) n FROM outbound_log WHERE learner=? AND unprompted=1 AND status='queued' AND india_day=?")
    .get(learner, indiaDate(now)).n;

// Queues one WhatsApp note for a verified (phone) learner and logs it.
export function queueNote(learner, text, type, { kind = type, reason, unprompted = false, ref = null, cardId = null, now = Date.now(), ttl = day } = {}) {
  const phone = db.prepare('SELECT phone FROM enrollments WHERE learner=?').get(learner)?.phone;
  if (!phone) return false;
  db.prepare('INSERT INTO outbound_notes(phone,payload,type,available,expires,challenge) VALUES(?,?,?,?,?,?)').run(phone, text, type, now, now + ttl,cardId);
  logOutbound(learner, kind, reason || kind, { unprompted, ref, now });
  return true;
}

// ---- The one gate ----
// learner: the wa_journey row (paused, quiet_start, quiet_end, learner).
export function canSendUnprompted(learner, kind, now = Date.now()) {
  if (!learner) return { ok: false, reason: 'no_whatsapp' };
  if (!rules.unpromptedPriority.includes(kind)) return { ok: false, reason: 'unknown_kind' };
  if (learner.paused) return { ok: false, reason: 'paused' };
  if (inQuietHours(indiaClock(now), learner.quiet_start || rules.quietStart, learner.quiet_end || rules.quietEnd))
    return { ok: false, reason: 'quiet_hours' };
  if (unpromptedToday(learner.learner, now) >= rules.unpromptedPerDay) return { ok: false, reason: 'daily_limit' };
  return { ok: true, reason: 'allowed' };
}

// ---- Copy: the learner's comfortable language where it exists, else English ----
const goalWords = {
  en: { job: 'your interview', study: 'your exam', abroad: 'your move abroad', personal: 'your big day' },
  hi: { job: 'इंटरव्यू', study: 'परीक्षा', abroad: 'विदेश यात्रा', personal: 'अपने ख़ास दिन' },
};
const goalPractice = { job: 'your interview', study: 'your studies', abroad: 'life abroad', personal: 'everyday conversations' };
export const langOf = (user) => (user?.comfort_language === 'Hindi' ? 'hi' : 'en');
const lifetimeHi = () => (rules.linkValidMinutes % 60 ? rules.linkValidMinutes + ' मिनट' : rules.linkValidMinutes / 60 + ' घंटा');
const twelve = (clock) => {
  const [h, m] = clock.split(':').map(Number);
  return (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + (h < 12 ? ' AM' : ' PM');
};
export const COPY = {
  paused: { en: 'Okay, I’ll stay quiet. Message me anytime 🙂', hi: 'ठीक है, मैं चुप रहूँगी। जब चाहें मैसेज कीजिए 🙂' },
  later: { en: 'Of course. Say “call” whenever you’re ready.', hi: 'ठीक है। जब तैयार हों, “call” लिखिए।' },
  askTime: {
    en: 'What time works for you? For example, “tomorrow at 6 AM” or “daily at 8 PM”, India time.',
    hi: 'आपके लिए कौन सा समय ठीक है? जैसे “कल सुबह 6 बजे” या “रोज़ शाम 8 बजे”।',
  },
  dailyQuiet: {
    en: (s, e) => 'Daily reminders stay outside your quiet hours (' + s + '–' + e + ' India time). What time outside them works?',
    hi: (s, e) => 'रोज़ के रिमाइंडर आपके शांत समय (' + s + '–' + e + ') के बाहर ही आते हैं। कोई और समय बताइए?',
  },
  scheduled: {
    en: (ask) => 'Done, ' + (ask.daily ? 'every day at ' + twelve(ask.clock) : twelve(ask.clock) + ' ' + (ask.tomorrow ? 'tomorrow' : 'today')) + ' ⏰',
    hi: (ask) => 'पक्का, ' + (ask.daily ? 'रोज़ ' + twelve(ask.clock) : (ask.tomorrow ? 'कल ' : 'आज ') + twelve(ask.clock)) + ' ⏰',
  },
  invite: {
    en: () => 'Tap to join Kiki in your browser. This private link lasts ' + linkLifetime() + '. ' + link('call'),
    hi: () => 'ब्राउज़र में Kiki से जुड़ने के लिए टैप कीजिए। यह निजी लिंक ' + lifetimeHi() + ' चलेगा। ' + link('call'),
  },
  noMinutes: {
    en: () => 'I’m out of practice credits. Fancy another chat? Treat me to a coffee and pick your minutes here: ' + link('me', '#plans'),
    hi: () => 'आपकी फ़्री कॉल ख़त्म हो गई हैं — अपना प्लान देखिए: ' + link('me', '#plans'),
  },
  nudge: { en: 'Ready to practise? Say “call me now”, “later”, or “daily at 8 PM”.', hi: 'प्रैक्टिस के लिए तैयार? “call”, “बाद में” या “रोज़ शाम 8 बजे” लिखिए।' },
  human: {
    en: 'No, I’m not a human. I’m Kiki, an AI English practice partner.',
    hi: 'नहीं, मैं इंसान नहीं हूँ। मैं Kiki हूँ, अंग्रेज़ी प्रैक्टिस के लिए एक AI साथी।',
  },
};
export const say = (user, key, ...args) => {
  const entry = COPY[key][langOf(user)] ?? COPY[key].en;
  return typeof entry === 'function' ? entry(...args) : entry;
};

// ---- Commands ----
// Unicode-aware whole-word matching: \b doesn't see Devanagari letters and vowel signs as word characters.
const norm = (text) =>
  String(text || '').normalize('NFC').toLowerCase().replace(/[०-९]/g, (c) => String('०१२३४५६७८९'.indexOf(c))).replace(/[’']/g, '').trim();
const wordRe = (phrases) =>
  new RegExp('(?<![\\p{L}\\p{M}\\p{N}])(?:' + phrases.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|') + ')(?![\\p{L}\\p{M}\\p{N}])', 'iu');
const STOP = wordRe(['stop', 'pause', 'unsubscribe', 'band karo', 'bandh karo', 'band kar do', 'mat bhejo', 'बंद करो', 'बंद कर दो', 'बन्द करो', 'मत भेजो']);
const LATER = wordRe(['not now', 'later', 'baad mein', 'baad me', 'bad me', 'बाद में', 'abhi nahi', 'abhi nahin', 'अभी नहीं', 'thanks', 'thank you', 'thanku', 'shukriya', 'शुक्रिया', 'धन्यवाद', 'no', 'nahi', 'nahin', 'नहीं', 'ना']);
const NOW = wordRe(['call', 'call me', 'now', 'abhi', 'अभी', 'baat karte hain', 'baat karein', 'baat karo', 'बात करते हैं', 'बात करें', 'yes', 'haan', 'han', 'हाँ', 'हां', 'ok', 'okay', 'sure', 'ready', 'start', 'कॉल', 'कॉल करो']);
const HUMAN = /are you (?:a )?(?:human|real|person|bot|robot|ai)|kya (?:aap|tum) (?:insaan|insan|human|real)|क्या (?:आप|तुम) (?:इंसान|असली)|you(?:’re|'re| are) (?:a )?(?:human|real person)/iu;
const TOMORROW = wordRe(['tomorrow', 'tmrw', 'kal', 'कल']);
const TODAY = wordRe(['today', 'aaj', 'आज', 'tonight']);
const DAILY = wordRe(['daily', 'every day', 'everyday', 'each day', 'roz', 'rozana', 'har din', 'रोज़', 'रोज', 'हर दिन']);
const PARTS = [
  ['morning', wordRe(['morning', 'subah', 'savere', 'सुबह', 'सवेरे'])],
  ['afternoon', wordRe(['afternoon', 'dopahar', 'dopehar', 'दोपहर'])],
  ['evening', wordRe(['evening', 'shaam', 'sham', 'शाम'])],
  ['night', wordRe(['night', 'tonight', 'raat', 'रात'])],
];
const CLOCK = /(?<![\p{L}\p{N}])(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?|baje|बजे)?(?![\p{L}\p{N}])/iu;
const isTimeWord = /(?<![\p{L}\p{N}])(?:at|baje|बजे)(?![\p{L}\p{N}])|\d\s*(?:am|pm)/iu;

// A time the learner asked for: { at, clock, daily, tomorrow } or null.
export function parseAsk(text, now = Date.now()) {
  const t = norm(text);
  const part = PARTS.find(([, re]) => re.test(t))?.[0] || null;
  const clockMatch = t.match(CLOCK);
  const tomorrow = TOMORROW.test(t);
  const daily = DAILY.test(t);
  const hasHour = clockMatch && (clockMatch[3] || isTimeWord.test(t) || part || tomorrow || daily || TODAY.test(t));
  if (!hasHour && !part && !(tomorrow || daily)) return null;
  let clock;
  const today = indiaDate(now);
  const date = (d) => indiaDate(atIndia(today, '12:00') + d * day);
  if (hasHour) {
    let h = Number(clockMatch[1]);
    const m = clockMatch[2] ? Number(clockMatch[2]) : 0;
    if (h > 23 || m > 59) return null;
    const marker = (clockMatch[3] || '').toLowerCase();
    if (marker.startsWith('p') && h < 12) h += 12;
    else if (marker.startsWith('a') && h === 12) h = 0;
    else if (!marker.startsWith('a') && !marker.startsWith('p') && h <= 12) {
      if (part === 'afternoon' || part === 'evening' || part === 'night') h = h === 12 ? 12 : h + 12;
      else if (part === 'morning') h = h === 12 ? 0 : h;
      else if (tomorrow || daily) h = h >= 7 && h <= 11 ? h : h === 12 ? 12 : h + 12;
      else {
        // "call me at 6": the next 6 o'clock, morning or evening.
        const pad = (x) => String(x).padStart(2, '0');
        const options = [h % 12, (h % 12) + 12].map((x) => {
          const at = atIndia(today, pad(x) + ':' + pad(m));
          return at > now ? at : at + day;
        });
        const at = Math.min(...options);
        return { at, clock: indiaClock(at), daily: false, tomorrow: indiaDate(at) !== today };
      }
    }
    clock = String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  } else if (part) clock = rules.partOfDay[part];
  else return null; // "tomorrow" with no time: ask for one
  let at = atIndia(tomorrow ? date(1) : today, clock);
  if (!tomorrow && at <= now) at = atIndia(date(1), clock);
  return { at, clock, daily, tomorrow: indiaDate(at) !== today };
}

// What a learner's message asks for: stop | human | time | later | now | null.
export function readCommand(text, now = Date.now()) {
  const t = norm(text);
  if (!t) return null;
  const words = t.split(/\s+/).length;
  if (STOP.test(t) && words <= 5) return { type: 'stop' };
  if (HUMAN.test(t)) return { type: 'human' };
  const ask = parseAsk(t, now);
  if (ask) return { type: 'time', ask };
  if ((TOMORROW.test(t) || isTimeWord.test(t)) && /call|baat|बात|कॉल/iu.test(t)) return { type: 'time', ask: null };
  if (LATER.test(t) && words <= 6) return { type: 'later' };
  if (NOW.test(t) && words <= 6) return { type: 'now' };
  return null;
}

// ---- Unprompted messages: what is due today, and which one goes ----
const shortDate = (date) => new Date(date + 'T12:00:00+05:30').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
function candidates(j, user, now) {
  const today = indiaDate(now);
  const startOfDay = atIndia(today, '00:00');
  const slotClock = j.daily_time || user.call_time || null;
  const slot = slotClock ? atIndia(today, slotClock) : null;
  const lang = langOf(user);
  const list = [];
  const calledSince = (t) => Boolean(db.prepare('SELECT 1 FROM calls WHERE user_id=? AND started_at>=?').get(user.id, new Date(t).toISOString()));
  const bank = allowance(user, now);

  if (!bank.reason && user.deadline_date === today && !sentBefore(user.id, 'deadline_warmup', today))
    list.push({ kind: 'deadline_warmup', ref: today, dueAt: slot ?? atIndia(today, j.quiet_end || rules.quietEnd),
      text: lang === 'hi'
        ? 'आज बड़ा दिन है! ' + (goalWords.hi[user.goal_category] || goalWords.hi.personal) + ' से पहले एक छोटी वॉर्म-अप कॉल करें? “call” लिखिए।'
        : 'Today’s the big day! Want a quick warm-up call before ' + (goalWords.en[user.goal_category] || goalWords.en.personal) + '? Say “call” and I’ll send the link.' });

  const ask = db.prepare(`SELECT id,sent_at FROM outbound_log WHERE learner=? AND india_day=? AND status='queued'
    AND kind IN ('requested_time','daily_checkin','deadline_warmup') ORDER BY id DESC LIMIT 1`).get(user.id, today);
  if (!bank.reason && ask && !calledSince(ask.sent_at) && !sentBefore(user.id, 'missed_call', String(ask.id)) && indiaDate(ask.sent_at + rules.missedCallAfterMs) === today)
    list.push({ kind: 'missed_call', ref: String(ask.id), dueAt: ask.sent_at + rules.missedCallAfterMs,
      text: lang === 'hi' ? 'आज हमारी बात नहीं हो पाई। कोई बात नहीं — जब फ़्री हों, “call” लिखिए।' : 'We missed each other today. No problem — say “call” whenever you’re free.' });

  if (!bank.reason && slot && now < slot + rules.requestedWindowMs && !sentBefore(user.id, 'daily_checkin', today) && !calledSince(startOfDay))
    list.push({ kind: 'daily_checkin', ref: today, dueAt: slot,
      text: bank.reason ? say(user, 'noMinutes')
        : lang === 'hi' ? 'आज की प्रैक्टिस के लिए तैयार? “call” लिखिए।'
          : 'Ready to practise for ' + (goalPractice[user.goal_category] || 'your goal') + '? Say “call” when you’re ready.' });

  const plan = db.prepare('SELECT * FROM minute_plans WHERE user_id=? ORDER BY id DESC LIMIT 1').get(user.id);
  if (plan && plan.kind === 'plan' && plan.ends_at > now && bank.balanceSeconds > 0 && bank.balanceSeconds < rules.lowMinutesThreshold * 60 &&
      !sentBefore(user.id, 'low_minutes', String(plan.id))) {
    const left = Math.ceil(bank.balanceSeconds / 60);
    list.push({ kind: 'low_minutes', ref: String(plan.id), dueAt: startOfDay,
      text: lang === 'hi'
        ? 'आपके प्लान में ' + left + ' मिनट बचे हैं। ₹' + pricing.topup.priceInr + ' में ' + pricing.topup.minutes + ' मिनट और लीजिए: ' + link('me', '#plans')
        : 'You have ' + left + ' minutes left on your plan. Add ' + pricing.topup.minutes + ' minutes for ₹' + pricing.topup.priceInr + ': ' + link('me', '#plans') });
  }

  const bought = db.prepare("SELECT 1 FROM minute_plans WHERE user_id=? AND kind='plan'").get(user.id);
  const first = db.prepare('SELECT min(c.ended_at) e FROM calls c JOIN call_minutes m ON m.call_id=c.id WHERE c.user_id=? AND c.ended_at IS NOT NULL').get(user.id)?.e;
  if (!bought && first && !sentBefore(user.id, 'unpaid_plan', 'once')) {
    const dueAt = Date.parse(first) + rules.unpaidReminderMs;
    if (indiaDate(dueAt) <= today)
      list.push({ kind: 'unpaid_plan', ref: 'once', dueAt,
        text: lang === 'hi'
          ? 'रोज़ प्रैक्टिस जारी रखना चाहेंगे? प्लान ₹' + pricing.deadline.perDayInr + ' प्रति दिन से शुरू: ' + link('me', '#plans')
          : 'I’m out of practice credits. Fancy another chat over a coffee? Plans start at ₹' + pricing.deadline.perDayInr + ' a day: ' + link('me', '#plans') });
  }

  if (plan && plan.kind === 'plan' && plan.ends_at > now && plan.ends_at - now <= rules.renewalBeforeMs &&
      !sentBefore(user.id, 'renewal', plan.id + ':' + plan.ends_at)) {
    const lastDay = indiaDate(plan.ends_at - 1);
    // A deadline after this plan ends gets a deadline plan; otherwise the 30-day plan.
    const q = quotePlans(user.deadline_date && user.deadline_date > lastDay ? user : { ...user, deadline_date: null }, now);
    const p = q.plans.find((x) => x.id === q.recommended);
    list.push({ kind: 'renewal', ref: plan.id + ':' + plan.ends_at, dueAt: Math.max(startOfDay, plan.ends_at - rules.renewalBeforeMs),
      text: lang === 'hi'
        ? 'आपका Kiki प्लान ' + shortDate(lastDay) + ' को ख़त्म होगा। जारी रखें? ' + p.label + ': ' + p.days + ' दिन · ' + p.minutesPerDay + ' मिनट रोज़ · ₹' + p.priceInr +
          '। एक बार का भुगतान, अपने-आप कुछ रिन्यू नहीं होता: ' + link('me', '#plans')
        : 'Your Kiki plan ends on ' + shortDate(lastDay) + '. Want to keep going? ' + p.label + ': ' + p.days + ' days · ' + p.minutesPerDay +
          ' min a day · ₹' + p.priceInr + '. It’s a one-time payment, nothing renews by itself: ' + link('me', '#plans') });
  }
  if (!j.paused && !bank.reason) {
    const dates=db.prepare('SELECT min(call_id) firstId,max(call_id) lastId FROM journey_cards WHERE user_id=?').get(user.id);
    if(dates.firstId){
      const firstDay=db.prepare('SELECT ended_at FROM calls WHERE id=?').get(dates.firstId).ended_at;
      const week=Math.floor((Date.parse(today)-Date.parse(indiaDate(Date.parse(firstDay))))/(7*day));
      if(week>0 && !sentBefore(user.id,'weekly_review',String(week))){
        const recent=db.prepare('SELECT j.snapshot,c.ended_at FROM journey_cards j JOIN calls c ON c.id=j.call_id WHERE j.user_id=? AND c.ended_at>=? ORDER BY j.call_id').all(user.id,new Date(now-7*day).toISOString());
        if(recent.length){
          const before=db.prepare('SELECT snapshot FROM journey_cards WHERE user_id=? AND call_id<(SELECT min(j.call_id) FROM journey_cards j JOIN calls c ON c.id=j.call_id WHERE j.user_id=? AND c.ended_at>=?) ORDER BY call_id DESC LIMIT 1').get(user.id,user.id,new Date(now-7*day).toISOString());
          const card=JSON.parse(recent.at(-1).snapshot);
          const previous=before ? JSON.parse(before.snapshot) : null;
          const gains=card.passed.filter(s=>previous?.theme!==card.theme || !previous.passed.includes(s));
          list.push({kind:'weekly_review',ref:String(week),cardId:dates.lastId,dueAt:startOfDay,text:'Your week with Kiki · '+recent.length+' practice chat'+(recent.length===1?'':'s')+'. '+(gains.length?'Milestones passed: '+gains.join(', ')+'. ':'')+'Next stop: '+card.next+'. '+link('me')});
        }
      }
    }
  }
  return list.sort((a, b) => rules.unpromptedPriority.indexOf(a.kind) - rules.unpromptedPriority.indexOf(b.kind));
}

// For each learner, the highest-priority message due today; the rest are dropped for the day.
export function planUnprompted(now = Date.now()) {
  const rows = db.prepare(`SELECT j.* FROM wa_journey j JOIN enrollments e ON e.learner=j.learner WHERE j.stage='ready'`).all();
  const sent = [];
  for (const j of rows) {
    const user = users.get(j.learner);
    if (!user) continue;
    const [top, ...rest] = candidates(j, user, now);
    if (!top) continue;
    for (const other of rest)
      if (!loggedToday(user.id, other.kind, 'dropped', 'lower_priority:' + top.kind, now))
        logOutbound(user.id, other.kind, 'lower_priority:' + top.kind, { unprompted: true, ref: other.ref, status: 'dropped', now });
    if (top.dueAt > now) continue;
    const gate = canSendUnprompted(j, top.kind, now);
    if (!gate.ok) {
      if (!loggedToday(user.id, top.kind, 'skipped', gate.reason, now))
        logOutbound(user.id, top.kind, gate.reason, { unprompted: true, ref: top.ref, status: 'skipped', now });
      continue;
    }
    if (queueNote(user.id, top.text, top.kind === 'daily_checkin' ? 'prompt' : 'offer', { kind: top.kind, reason: 'priority:' + top.kind, unprompted: true, ref: top.ref, cardId:top.cardId??null, now }))
      sent.push({ learner: user.id, kind: top.kind });
  }
  return sent;
}
