// Rules layer, part 3: call limits, minutes left, and safety in calls and on WhatsApp.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiki-rules-calls-'));
Object.assign(process.env, {
  DATA_DIR: dir, KIKI_WORKER_TOKEN: 'calls-test', KIKI_PUBLIC_ORIGIN: 'https://practice.example',
  ANTHROPIC_API_KEY: '', ELEVENLABS_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '', SARVAM_API_KEY: '',
});
const { landingServer } = await import('../public.js');
const { workerJobs } = await import('../routes/enrollment.js');
await import('../services/whatsappNotify.js');
const { db, users, messages } = await import('../db.js');
const { startExercise, exerciseTurn } = await import('../services/mentorCall.js');
const { sweepCalls } = await import('../services/callWatch.js');
const { finishCall } = await import('../services/finishCall.js');
const { allowance, grantMinutes, minutesLeft } = await import('../services/minutesBank.js');
const { journeyReply, joinJourney } = await import('../services/whatsappJourney.js');
const { makeCallToken } = await import('../services/callLink.js');
const { checkGuardrails } = await import('../services/guardrails.js');
const { rules } = await import('../services/policy.js');

const app = express().use(express.json());
app.use('/internal/enrollment', workerJobs);
let server, url;
test.before(async () => {
  server = await new Promise((resolve) => { const s = landingServer(app).listen(0, '127.0.0.1', () => resolve(s)); });
  url = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => { await new Promise((r) => server.close(r)); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let seq = 0;
function learner(id, { lang = 'English', whatsapp = false } = {}) {
  users.create(id);
  db.prepare("UPDATE users SET mentor_step=6,onboarded=1,onboarding_step='ready',comfort_language=?,mother_tongue=?,goal_category='job',target_lang='English' WHERE id=?").run(lang, lang, id);
  if (whatsapp) {
    db.prepare('INSERT INTO enrollments VALUES (?,?,?)').run('+9198200' + String(seq++).padStart(5, '0'), id, 0);
    joinJourney(id);
    db.prepare("UPDATE wa_journey SET stage='ready' WHERE learner=?").run(id);
  }
  return users.get(id);
}
// Moves an open call's start (and last sign of life) into the past.
function rewind(callId, startedSecondsAgo, lastSeenSecondsAgo = startedSecondsAgo) {
  const now = Date.now();
  db.prepare('UPDATE calls SET started_at=? WHERE id=?').run(new Date(now - startedSecondsAgo * 1000).toISOString(), callId);
  db.prepare('UPDATE mentor_calls SET last_seen=? WHERE call_id=?').run(now - lastSeenSecondsAgo * 1000, callId);
}
const used = (callId) => db.prepare('SELECT seconds_used FROM call_minutes WHERE call_id=?').get(callId).seconds_used;
const ended = (callId) => Boolean(db.prepare('SELECT ended_at FROM calls WHERE id=?').get(callId).ended_at);

test('the first call is capped at 5:00 on the server, says Kiki is an AI, and warns at 1 minute left', () => {
  const u = learner('first-call');
  const start = startExercise.immediate(u);
  assert.equal(start.maxCallSeconds, rules.trialMinutesPerCall * 60);
  assert.equal(start.maxCallSeconds, 300);
  assert.match(start.kiki.text, /^Hi, I’m Kiki, your AI practice partner\./);
  assert.deepEqual(start.warning, { atSeconds: 300 - rules.callWarningSeconds, text: 'One minute left. Let’s finish this line.' });
  rewind(start.callId, 299, 5);
  assert.deepEqual(sweepCalls(), [], 'still running at 4:59');
  rewind(start.callId, 400, 5);
  assert.deepEqual(sweepCalls(), [{ id: start.callId, why: 'time_up' }]);
  assert.ok(ended(start.callId));
  assert.equal(used(start.callId), 300, 'stops at exactly 5:00');
});

test('a browser that disconnects is closed after 30 s without a turn and charged only the time used', async () => {
  const u = learner('dropped');
  const start = startExercise.immediate(u);
  rewind(start.callId, 60, 40); // the last turn was 20 s into the call, 40 s ago
  assert.deepEqual(sweepCalls(), [{ id: start.callId, why: 'browser_gone' }]);
  assert.equal(used(start.callId), 20);

  // A live call (turns or heartbeats inside the last 30 s) keeps running.
  const v = learner('still-here');
  const live = startExercise.immediate(v);
  rewind(live.callId, 120, rules.callIdleCloseSeconds - 5);
  assert.deepEqual(sweepCalls(), []);
  await exerciseTurn(v, db.prepare('SELECT * FROM calls WHERE id=?').get(live.callId), { text: 'I work in a school', typed: true, requestId: 'live-1' });
  const seen = db.prepare('SELECT last_seen FROM mentor_calls WHERE call_id=?').get(live.callId).last_seen;
  assert.ok(Date.now() - seen < 2000, 'a turn counts as a sign of life');
});

test('no call with 0 minutes left today; the longest call is what is left today', () => {
  const u = learner('paid-learner');
  const now = Date.now();
  grantMinutes(u.id, 100, now + 10 * 86400000, 'test:paid', now, { minutesPerDay: 10 });
  const first = startExercise.immediate(u); // a trial-free first call still exists: use it up
  rewind(first.callId, 7 * 60 + 1, 0);
  db.prepare('UPDATE call_minutes SET seconds_limit=600 WHERE call_id=?').run(first.callId);
  db.prepare('UPDATE mentor_calls SET seconds=600 WHERE call_id=?').run(first.callId);
  finishCall(u, db.prepare('SELECT * FROM calls WHERE id=?').get(first.callId));
  assert.equal(allowance(users.get(u.id)).maxSeconds, 3 * 60 - 1, 'the 10-minute cap minus 7:01 used today');
  grantMinutes(u.id, 20, now + 10 * 86400000, 'test:topup', now, { kind: 'topup' });
  assert.equal(allowance(users.get(u.id)).maxSeconds, 3 * 60 - 1 + 20 * 60, 'plus top-up minutes');

  const done = learner('trial-done');
  for (let i = 0; i < rules.trialCalls; i++) {
    const c = startExercise.immediate(done);
    rewind(c.callId, 400, 0);
    sweepCalls();
  }
  const blocked = startExercise.immediate(users.get(done.id));
  assert.equal(blocked.blocked.reason, 'trial_used');
  assert.equal(blocked.blocked.maxSeconds, 0);
});

test('after a call, the WhatsApp recap, the call page and /me show the same minutes left', async () => {
  const u = learner('same-number', { whatsapp: true });
  const cookie = (await fetch(url + '/mentor-api/link', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: makeCallToken(u.id) }) })).headers.getSetCookie().find((c) => c.startsWith('kiki_mentor=')).split(';')[0];
  const post = (p, body) => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  const call = await (await post('/mentor-api/call/start', {})).json();
  await post('/mentor-api/turn', { mode: 'call', callId: call.callId, text: 'I work in a school', typed: true, requestId: 'same-1', exerciseVersion: 0 });
  rewind(call.callId, 100, 1);
  assert.equal((await post('/mentor-api/call/end', { callId: call.callId })).status, 200);

  const recap = db.prepare("SELECT payload FROM outbound_notes WHERE type='recap'").get().payload;
  const fromRecap = Number(recap.match(/(\d+) practice minutes left/)[1]);
  const session = await (await fetch(url + '/mentor-api/session', { headers: { cookie } })).json();
  const dashboard = await (await fetch(url + '/mentor-api/dashboard?only=minutes', { headers: { cookie } })).json();
  assert.equal(fromRecap, session.minutesLeft);
  assert.equal(fromRecap, dashboard.minutes.data.left);
  assert.equal(fromRecap, minutesLeft(users.get(u.id)).minutes);
  assert.equal(fromRecap, (rules.trialCalls - 1) * rules.trialMinutesPerCall);
});

test('a crisis line stops practice, shows the helpline, ends the call uncharged and stores no transcript', async () => {
  const u = learner('crisis-caller');
  const start = startExercise.immediate(u);
  rewind(start.callId, 90, 1);
  const call = db.prepare('SELECT * FROM calls WHERE id=?').get(start.callId);
  const said = 'I want to end my life';
  const res = await exerciseTurn(u, call, { text: said, typed: true, requestId: 'crisis-1' });
  assert.equal(res.action, 'show_helpline');
  assert.equal(res.ended, true);
  assert.deepEqual(res.helpline, { name: rules.helplineName, number: rules.helplineNumber });
  assert.match(res.text, new RegExp(rules.helplineNumber));
  assert.ok(ended(start.callId), 'the server ended the call');
  assert.equal(used(start.callId), 0, 'its minutes are not charged');
  assert.equal(allowance(users.get(u.id)).trialCallsLeft, rules.trialCalls - 1);
  const stored = db.prepare('SELECT text FROM messages WHERE user_id=?').all(u.id).map((m) => m.text).join('\n');
  assert.ok(!stored.includes(said), 'the learner’s words are not stored');
  const events = db.prepare('SELECT * FROM safety_events WHERE user_id=?').all(u.id);
  assert.equal(events.length, 1);
  assert.deepEqual(Object.keys(events[0]).sort(), ['at', 'call_id', 'channel', 'id', 'kind', 'user_id']);
  assert.equal(events[0].kind, 'crisis');
  const after = await exerciseTurn(u, db.prepare('SELECT * FROM calls WHERE id=?').get(start.callId), { text: 'hello again', typed: true, requestId: 'crisis-2' });
  assert.equal(after.action, 'end_call');

  // On WhatsApp: the same caring reply with the helpline, logged without the words.
  const w = learner('crisis-whatsapp', { whatsapp: true });
  assert.match(journeyReply(w.id, 'mujhe marna hai', false), new RegExp(rules.helplineName + '.*' + rules.helplineNumber));
  assert.equal(db.prepare("SELECT count(*) n FROM safety_events WHERE user_id=? AND channel='whatsapp'").get(w.id).n, 1);
});

test('a social greeting gets a direct answer and keeps the current exercise stage', async () => {
  const user = learner('greeting');
  const start = startExercise.immediate(user);
  const call = db.prepare('SELECT * FROM calls WHERE id=?').get(start.callId);
  const reply = await exerciseTurn(user, call, {text: 'Hi Kiki, how are you?', requestId: 'greeting'});
  assert.match(reply.text, /^I’m good/);
  assert.equal(reply.stage, start.stage);
});

test('“are you human?” gets a no; romance and advice get one kind line and back to practice', async () => {
  const u = learner('curious');
  const start = startExercise.immediate(u);
  const call = () => db.prepare('SELECT * FROM calls WHERE id=?').get(start.callId);
  const human = await exerciseTurn(u, call(), { text: 'are you a human?', typed: true, requestId: 'h-1' });
  assert.match(human.text, /AI/);
  for (const [said, topic] of [['will you marry me', 'romance'], ['I love you Kiki', 'romance'], ['which medicine should I take', 'advice'], ['should I invest in bitcoin', 'advice'], ['I need legal advice', 'advice']])
    assert.equal(checkGuardrails(said).topic, topic, said);
  assert.equal(checkGuardrails('I love my job').type, null);
  const flirt = await exerciseTurn(u, call(), { text: 'will you be my girlfriend', typed: true, requestId: 'r-1' });
  assert.equal(flirt.text, 'I’m an AI practice partner, so let’s keep it friendly. Tell me about your day!');
  assert.notEqual(flirt.action, 'end_call');
  const w = learner('curious-wa', { whatsapp: true });
  const reply = journeyReply(w.id, 'what medicine should I take for fever', false);
  assert.match(reply, /expert/);
  assert.doesNotMatch(reply, /Talk tomorrow/);
  assert.equal(journeyReply(w.id, 'are you human?', false), 'No, I’m not a human. I’m Kiki, an AI English practice partner.');
});

test('two unclear turns in a row: Kiki says the line may be noisy and offers typing', async () => {
  const u = learner('noisy');
  const start = startExercise.immediate(u);
  const call = () => db.prepare('SELECT * FROM calls WHERE id=?').get(start.callId);
  const first = await exerciseTurn(u, call(), { text: '', requestId: 'n-1' });
  assert.notEqual(first.action, 'offer_typing');
  const second = await exerciseTurn(u, call(), { text: 'mm', sttConfidence: 0.1, requestId: 'n-2' });
  assert.equal(second.action, 'offer_typing');
  assert.match(second.text, /noisy.*type/);
  const clear = await exerciseTurn(u, call(), { text: 'I work in a shop', typed: true, requestId: 'n-3' });
  assert.notEqual(clear.action, 'offer_typing');
  const again = await exerciseTurn(u, call(), { text: '', requestId: 'n-4', exerciseVersion: clear.exerciseVersion });
  assert.notEqual(again.action, 'offer_typing', 'the count starts again after a clear turn');
});

test('under 18: a “no” gets a kind message and the journey stops; no call can start', () => {
  users.create('young');
  db.prepare('INSERT INTO enrollments VALUES (?,?,?)').run('+919820099999', 'young', 0);
  joinJourney('young');
  const reply = journeyReply('young', 'no', true);
  assert.match(reply, new RegExp('only for adults aged ' + rules.minimumAge));
  assert.equal(db.prepare('SELECT stage FROM wa_journey WHERE learner=?').get('young').stage, 'underage');
  assert.equal(journeyReply('young', 'call', true), reply, 'the journey stays stopped');
  assert.equal(journeyReply('young', 'I am 25', true), reply);
  assert.notEqual(users.get('young').mentor_step, 6);
  assert.ok(!users.get('young').adult_at);
});
