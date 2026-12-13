// Rules layer, part 2: WhatsApp commands and the unprompted-message rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiki-rules-msg-'));
Object.assign(process.env, { DATA_DIR: dir, KIKI_PUBLIC_ORIGIN: 'https://practice.example', ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '', SARVAM_API_KEY: '' });
await import('../routes/mentor.js');
await import('../routes/enrollment.js');
const { db, users } = await import('../db.js');
const { readCommand, parseAsk, canSendUnprompted, planUnprompted, unpromptedToday } = await import('../services/messaging.js');
const { journeyReply, queueDue, joinJourney } = await import('../services/whatsappJourney.js');
const { rules } = await import('../services/policy.js');
test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const at = (date, clock) => Date.parse(date + 'T' + clock + ':00+05:30');
const D = '2027-01-10';
let phoneSeq = 1000;
function learner(id, { lang = 'English', dailyTime = null, deadline = null, paused = 0 } = {}) {
  users.create(id);
  db.prepare('INSERT INTO enrollments VALUES (?,?,?)').run('+9198100' + phoneSeq++, id, 0);
  joinJourney(id);
  db.prepare("UPDATE wa_journey SET stage='ready',daily_time=?,paused=? WHERE learner=?").run(dailyTime, paused, id);
  db.prepare("UPDATE users SET mentor_step=6,onboarded=1,onboarding_step='ready',comfort_language=?,deadline_date=?,goal_category='job' WHERE id=?").run(lang, deadline, id);
  return id;
}
const notes = (id) =>
  db.prepare('SELECT o.type,o.payload FROM outbound_notes o JOIN enrollments e ON e.phone=o.phone WHERE e.learner=? ORDER BY o.id').all(id);
const journey = (id) => db.prepare('SELECT * FROM wa_journey WHERE learner=?').get(id);
const log = (id) => db.prepare('SELECT kind,reason,unprompted,status FROM outbound_log WHERE learner=? ORDER BY id').all(id);
function pastCall(id, endedAt) {
  const call = db.prepare('INSERT INTO calls(user_id,started_at,ended_at) VALUES(?,?,?)')
    .run(id, new Date(endedAt - 300000).toISOString(), new Date(endedAt).toISOString()).lastInsertRowid;
  db.prepare('INSERT INTO call_minutes(call_id,user_id,plan_id,seconds_limit,seconds_used,practice_day) VALUES(?,?,NULL,300,300,?)')
    .run(call, id, new Date(endedAt + 19800000).toISOString().slice(0, 10));
}

test('commands in English, Hindi and Hinglish, typed or spoken, with Devanagari matched as whole words', () => {
  const morning = at(D, '08:00');
  const type = (text, now = morning) => readCommand(text, now)?.type ?? null;
  for (const t of ['हाँ', 'हां', 'call', 'now', 'baat karte hain', 'बात करते हैं', 'yes', 'ok']) assert.equal(type(t), 'now', t);
  for (const t of ['नहीं', 'बाद में', 'baad mein', 'not now', 'later', 'thanks', 'अभी नहीं', 'abhi nahi']) assert.equal(type(t), 'later', t);
  for (const t of ['stop', 'pause', 'band karo', 'बंद करो', 'Stop.']) assert.equal(type(t), 'stop', t);
  assert.equal(type('are you human?'), 'human');
  assert.equal(type('क्या आप इंसान हैं?'), 'human');
  // Whole words only: these contain a command inside another word.
  assert.equal(type('callous'), null);
  assert.equal(type('नहींतो'), null);
  assert.equal(type('stopwatch'), null);
  assert.equal(type('I want to stop feeling nervous at interviews'), null);

  const when = (text, now = morning) => { const a = parseAsk(text, now); return a && [new Date(a.at + 19800000).toISOString().slice(0, 16), a.daily]; };
  assert.deepEqual(when('call me at 6'), ['2027-01-10T18:00', false], 'the next 6 o’clock');
  assert.deepEqual(when('call me at 6', at(D, '19:00')), ['2027-01-11T06:00', false]);
  assert.deepEqual(when('6 baje'), ['2027-01-10T18:00', false]);
  assert.deepEqual(when('tomorrow evening'), ['2027-01-11T' + rules.partOfDay.evening, false]);
  assert.deepEqual(when('kal shaam'), ['2027-01-11T' + rules.partOfDay.evening, false]);
  assert.deepEqual(when('कल शाम'), ['2027-01-11T' + rules.partOfDay.evening, false]);
  assert.deepEqual(when('कल शाम 6 बजे'), ['2027-01-11T18:00', false]);
  assert.deepEqual(when('कल सुबह ७ बजे'), ['2027-01-11T07:00', false], 'Devanagari digits');
  assert.deepEqual(when('tomorrow at 6 AM'), ['2027-01-11T06:00', false]);
  assert.deepEqual(when('daily at 8 PM'), ['2027-01-10T20:00', true]);
  assert.deepEqual(when('roz shaam 7 baje'), ['2027-01-10T19:00', true]);
  assert.equal(parseAsk('I have 2 interviews'), null);
});

test('"बाद में" gets a short reply with no link; "कल शाम 6 बजे" schedules a call ask and confirms it', () => {
  const now = at(D, '09:00');
  const hi = learner('hindi-learner', { lang: 'Hindi' });
  const later = journeyReply(hi, 'बाद में', true, now);
  assert.equal(later, 'ठीक है। जब तैयार हों, “call” लिखिए।');
  assert.doesNotMatch(later, /https?:|\{\{link/);
  assert.equal(journeyReply(hi, 'कल शाम 6 बजे', true, now), 'पक्का, कल 6 PM ⏰');
  assert.equal(journey(hi).next_at, at('2027-01-11', '18:00'));
  assert.equal(journey(hi).is_requested, 1);
  const en = learner('english-learner');
  assert.equal(journeyReply(en, 'call me at 6', false, at(D, '19:00')), 'Done, 6 AM tomorrow ⏰');
  assert.match(journeyReply(en, 'baat karte hain', true, now), /\{\{link:call\}\}/, 'a call link now');
  assert.equal(journeyReply(en, 'are you human?', false, now), 'No, I’m not a human. I’m Kiki, an AI English practice partner.');
});

test('stop pauses every unprompted message until the learner writes again', () => {
  const id = learner('stopper', { dailyTime: '18:00' });
  assert.equal(journeyReply(id, 'band karo', false, at(D, '10:00')), 'Okay, I’ll stay quiet. Message me anytime 🙂');
  assert.equal(journey(id).paused, 1);
  planUnprompted(at(D, '18:00'));
  assert.deepEqual(notes(id), [], 'paused: no daily check-in');
  assert.ok(log(id).some((r) => r.status === 'skipped' && r.reason === 'paused'));
  journeyReply(id, 'hi', false, at(D, '19:00'));
  assert.equal(journey(id).paused, 0, 'any message from the learner ends the pause');
  planUnprompted(at('2027-01-11', '18:00'));
  assert.equal(notes(id).length, 1);
});

test('paused or in quiet hours: nothing unprompted is sent; a time the learner asked for is sent and not counted', () => {
  const quiet = learner('quiet-learner', { dailyTime: '22:00' });
  planUnprompted(at(D, '22:00'));
  assert.deepEqual(notes(quiet), [], '22:00 is inside quiet hours');
  assert.equal(canSendUnprompted(journey(quiet), 'daily_checkin', at(D, '22:00')).reason, 'quiet_hours');

  const paused = learner('paused-learner', { dailyTime: '18:00', paused: 1 });
  assert.deepEqual(canSendUnprompted(journey(paused), 'daily_checkin', at(D, '18:00')), { ok: false, reason: 'paused' });

  // The learner asks for 11 PM: inside quiet hours, sent anyway, once.
  journeyReply(quiet, 'call me at 11 pm', false, at(D, '20:00'));
  queueDue(at(D, '23:00'));
  const sent = notes(quiet);
  assert.equal(sent.length, 1);
  assert.match(sent[0].payload, /\{\{link:call\}\}/);
  assert.equal(unpromptedToday(quiet, at(D, '23:00')), 0, 'a requested time never counts');
  assert.deepEqual(log(quiet).filter((r) => r.kind === 'requested_time'), [{ kind: 'requested_time', reason: 'learner_asked', unprompted: 0, status: 'queued' }]);
  queueDue(at(D, '23:05'));
  assert.equal(notes(quiet).length, 1, 'only once');
});

test('two messages due the same day: only the higher-priority one is sent, and the day’s limit holds', () => {
  process.env.KIKI_TRIAL_CALLS='2'; // Both offers must be eligible to test their ordering.
  // The deadline is today and the first call ended long ago with no plan bought, so the
  // deadline-day warm-up and the unpaid-plan reminder are both due.
  const id = learner('busy-day', { deadline: D });
  pastCall(id, at('2027-01-08', '12:00'));
  planUnprompted(at(D, '07:30'));
  assert.deepEqual(notes(id), [], 'quiet hours: the warm-up waits for 08:00, and outranks the reminder');
  planUnprompted(at(D, '10:00'));
  const sent = notes(id);
  assert.equal(sent.length, 1);
  assert.match(sent[0].payload, /big day/);
  for (const clock of ['11:00', '15:00', '20:30']) planUnprompted(at(D, clock));
  assert.equal(notes(id).length, 1, 'nothing else that day');
  const rows = log(id);
  assert.ok(rows.some((r) => r.kind === 'unpaid_plan' && r.status === 'dropped' && r.reason === 'lower_priority:deadline_warmup'));
  assert.ok(rows.some((r) => r.kind === 'deadline_warmup' && r.status === 'queued' && r.unprompted === 1));
  // The next day the reminder (sent once) goes out.
  planUnprompted(at('2027-01-11', '10:00'));
  assert.match(notes(id).at(-1).payload, /Plans start at/);
  planUnprompted(at('2027-01-12', '10:00'));
  assert.equal(notes(id).length, 2, 'the unpaid-plan reminder is sent once');

  // A daily check-in outranks the unpaid-plan reminder: on a day with a call time, only the check-in goes.
  const daily = learner('daily-and-unpaid', { dailyTime: '18:00' });
  pastCall(daily, at('2027-01-08', '12:00'));
  for (const clock of ['10:00', '18:00', '19:00']) planUnprompted(at(D, clock));
  assert.deepEqual(notes(daily).map((n) => n.type), ['prompt']);
  assert.match(notes(daily)[0].payload, /Ready to practise/);
});

test('a missed call ask gets one reminder; the unpaid-plan reminder waits 2 hours after the first call', () => {
  const id = learner('missed');
  journeyReply(id, 'call me at 7 am', false, at(D, '06:00'));
  queueDue(at(D, '07:00'));
  planUnprompted(at(D, '07:59'));
  assert.equal(notes(id).length, 1);
  planUnprompted(at(D, '08:00'));
  assert.match(notes(id).at(-1).payload, /missed each other/);
  planUnprompted(at(D, '12:00'));
  assert.equal(notes(id).length, 2, 'once');

  const fresh = learner('fresh-caller');
  pastCall(fresh, at(D, '12:00'));
  planUnprompted(at(D, '13:59'));
  assert.equal(notes(fresh).length, 0, 'not before 2 hours');
  planUnprompted(at(D, '14:00'));
  assert.equal(notes(fresh).length, 1);
});

test('every outbound message is logged with its kind, time and reason; replies never count', () => {
  const id = learner('logged', { lang: 'Hindi' });
  journeyReply(id, 'हाँ', true, at(D, '09:00'));
  journeyReply(id, 'thanks', true, at(D, '09:01'));
  const rows = db.prepare('SELECT kind,sent_at,reason,unprompted FROM outbound_log WHERE learner=?').all(id);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.kind === 'reply' && r.reason === 'learner_message' && r.unprompted === 0 && r.sent_at >= at(D, '09:00')));
  assert.equal(unpromptedToday(id, at(D, '09:02')), 0);
});
