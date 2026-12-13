// Rules layer, part 1: sign-in codes, links sent on WhatsApp, the session cookie, log out, and
// the private API's routes that name a learner.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiki-rules-login-'));
Object.assign(process.env, {
  DATA_DIR: dir, KIKI_WORKER_TOKEN: 'rules-test', KIKI_PUBLIC_ORIGIN: 'https://practice.example', ADMIN_PASSWORD: '',
  ANTHROPIC_API_KEY: '', ELEVENLABS_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '', SARVAM_API_KEY: '',
});
const { landingServer } = await import('../public.js');
const { enrollment, workerJobs } = await import('../routes/enrollment.js');
const { default: mentor } = await import('../routes/mentor.js');
const { default: wordsRouter } = await import('../routes/words.js');
const { default: whatsappRouter } = await import('../routes/whatsapp.js');
const { default: adminRouter } = await import('../routes/admin.js');
const { protectPrivateApi } = await import('../services/privateApi.js');
const { readCallToken } = await import('../services/callLink.js');
const { journeyReply, queueDue, joinJourney } = await import('../services/whatsappJourney.js');
const { rules } = await import('../services/policy.js');
const { db, users } = await import('../db.js');

// The private app as index.js builds it.
const app = express();
app.use(express.json());
app.use('/signup', enrollment);
app.use('/mentor-api', mentor);
app.use('/internal/enrollment', workerJobs);
protectPrivateApi(app);
app.use('/api/whatsapp', whatsappRouter);
app.use('/api/words', wordsRouter);
app.use('/api/admin', adminRouter);

async function listen(handler) {
  const server = await new Promise((resolve) => { const s = handler.listen(0, '127.0.0.1', () => resolve(s)); });
  return { url: 'http://127.0.0.1:' + server.address().port, close: () => new Promise((r) => server.close(r)) };
}
const post = (url, body = {}, headers = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
let priv, pub;
test.before(async () => { priv = await listen(app); pub = await listen(landingServer(app)); });
test.after(async () => { await priv.close(); await pub.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const worker = (action, body) => post(priv.url + '/internal/enrollment/' + action, body, { authorization: 'Bearer rules-test' });

let clock = null;
function freezeAt(t, ms) {
  clock = ms;
  t.mock.method(Date, 'now', () => clock);
}
// Requests a code for phone and has the worker deliver it; returns { challenge, code }.
async function codeFor(phone, learner) {
  db.prepare('DELETE FROM outbound_notes').run();
  const started = await post(pub.url + '/signup/start', { phone, consent: true, adult: true });
  assert.equal(started.status, 202);
  const { challenge } = await started.json();
  const { job } = await (await worker('claim')).json();
  assert.equal(job.type, 'code');
  assert.equal(job.validMinutes, rules.otpValidMinutes);
  assert.equal((await worker('delivered', { ...job, learner })).status, 200);
  return { challenge, code: job.payload };
}

test('sign-in codes: 6 digits stored hashed, 3 wrong codes lock the phone for 15 minutes, then a new code works', async (t) => {
  const t0 = Date.parse('2026-12-13T10:00:00Z');
  freezeAt(t, t0);
  const phone = '+919800001001';
  const { challenge, code } = await codeFor(phone, 'otp-learner');
  assert.match(code, /^\d{6}$/);
  const stored = db.prepare('SELECT digest FROM login_attempts WHERE id=?').get(challenge).digest;
  assert.ok(!stored.includes(code), 'only a hash is stored');
  const wrong = code === '000000' ? '111111' : '000000';
  const verify = (c) => post(pub.url + '/signup/verify', { challenge, code: c });
  assert.equal((await verify(wrong)).status, 401);
  assert.equal((await verify(wrong)).status, 401);
  assert.equal((await verify(wrong)).status, 429, 'the 3rd wrong code locks the phone');
  const fourth = await verify(code);
  assert.equal(fourth.status, 429, 'locked: even the right code is refused');
  assert.match((await fourth.json()).error, /15 minutes/);
  assert.equal((await post(pub.url + '/signup/start', { phone, consent: true, adult: true })).status, 429, 'no new code while locked');
  clock = t0 + rules.otpLockMs - 1000;
  assert.equal((await post(pub.url + '/signup/start', { phone, consent: true, adult: true })).status, 429, 'still locked at 14:59');
  clock = t0 + rules.otpLockMs + 1000;
  const again = await codeFor(phone, 'otp-learner');
  const ok = await post(pub.url + '/signup/verify', again);
  assert.equal(ok.status, 200);
  assert.ok(!db.prepare('SELECT 1 FROM otp_locks WHERE phone=?').get(phone), 'a correct code clears the count');
});

test('sign-in codes expire after 5 minutes; an undelivered code gets the same answer as a wrong one', async (t) => {
  const t0 = Date.parse('2026-12-13T11:00:00Z');
  freezeAt(t, t0);
  const late = await codeFor('+919800001002', 'late-learner');
  clock = t0 + rules.otpValidMs + 1000;
  assert.equal((await post(pub.url + '/signup/verify', late)).status, 401);
  // A number with no WhatsApp never gets the code delivered: same 401 as a wrong code.
  const started = await post(pub.url + '/signup/start', { phone: '+919800001003', consent: true, adult: true });
  const { challenge } = await started.json();
  const res = await post(pub.url + '/signup/verify', { challenge, code: '123456' });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'Check your code or request a new one.' });
});

test('sign-in codes: at most 3 per phone and 10 per IP an hour', async (t) => {
  freezeAt(t, Date.parse('2026-12-14T10:00:00Z'));
  db.prepare('DELETE FROM outbound_notes').run();
  for (let i = 0; i < 3; i++) assert.equal((await post(pub.url + '/signup/start', { phone: '+919800002000', consent: true, adult: true })).status, 202);
  assert.equal((await post(pub.url + '/signup/start', { phone: '+919800002000', consent: true, adult: true })).status, 429);
  for (let i = 1; i <= 7; i++) assert.equal((await post(pub.url + '/signup/start', { phone: '+91980000200' + i, consent: true, adult: true })).status, 202);
  assert.equal((await post(pub.url + '/signup/start', { phone: '+919800002099', consent: true, adult: true })).status, 429, 'the 11th request from one IP');
  db.prepare('DELETE FROM outbound_notes').run();
});

function readyLearner(id, phone) {
  users.create(id);
  db.prepare('INSERT INTO enrollments VALUES (?,?,?)').run(phone, id, Date.now());
  joinJourney(id);
  db.prepare("UPDATE wa_journey SET stage='ready' WHERE learner=?").run(id);
  db.prepare("UPDATE users SET mentor_step=6,onboarded=1,onboarding_step='ready',comfort_language='English',call_time='18:00' WHERE id=?").run(id);
}

test('a link Kiki sends lasts one hour from when it is sent, not from when it was scheduled', async (t) => {
  const asked = Date.parse('2026-12-15T08:00:00+05:30');
  freezeAt(t, asked);
  db.prepare('DELETE FROM outbound_notes').run();
  readyLearner('link-learner', '+919800003001');
  assert.equal(journeyReply('link-learner', 'tomorrow at 6 AM', false, asked), 'Done, 6 AM tomorrow ⏰');
  const due = Date.parse('2026-12-16T06:00:00+05:30');
  queueDue(due);
  const queued = db.prepare("SELECT payload FROM outbound_notes WHERE type='prompt'").get().payload;
  assert.match(queued, /\{\{link:call\}\}/, 'no link exists until the message is sent');
  // The worker only gets to it 10 minutes later (it was reconnecting). A call ask that is more
  // than 15 minutes late is dropped instead of sent.
  const sent = due + 10 * 60000;
  clock = sent;
  const { job } = await (await worker('claim')).json();
  const key = job.payload.match(/https:\/\/practice\.example\/call#join=([a-f0-9]{64})/)[1];
  const row = db.prepare('SELECT expires FROM wa_links ORDER BY rowid DESC LIMIT 1').get();
  assert.equal(row.expires, sent + rules.linkValidMs);
  clock = due + rules.linkValidMs + 5 * 60000; // over an hour after the scheduled time, under an hour after sending
  const join = await post(pub.url + '/signup/join', { key });
  assert.equal(join.status, 200);
  await worker('delivered', { ...job, learner: 'link-learner' });

  // Signed dashboard links in queued notes work the same way.
  db.prepare("INSERT INTO outbound_notes(phone,payload,type,available,expires) VALUES(?,?,'note',?,?)")
    .run('+919800003001', 'Your dashboard: {{link:me}}', sent, sent + 86400000);
  const later = sent + 30 * 60000;
  clock = later;
  const note = (await (await worker('claim')).json()).job;
  const token = note.payload.match(/\/me\?wa=(\S+)/)[1];
  assert.equal(readCallToken(token, later + rules.linkValidMs - 1000), 'link-learner');
  assert.equal(readCallToken(token, later + rules.linkValidMs + 1000), null);
  await worker('delivered', { ...note, learner: 'link-learner' });
  // An expired one-time link shows the copy that tells the learner what to send.
  const expired = await post(pub.url + '/signup/join', { key: 'f'.repeat(64) });
  assert.equal(expired.status, 401);
  assert.equal((await expired.json()).error, 'This link has expired. Send “call” to Kiki on WhatsApp for a new one.');
});

test('the session cookie lasts 30 days, is httpOnly, sameSite lax and secure on HTTPS; log out ends it', async () => {
  readyLearner('cookie-learner', '+919800004001');
  const { makeCallToken } = await import('../services/callLink.js');
  const linked = await post(pub.url + '/mentor-api/link', { token: makeCallToken('cookie-learner') });
  assert.equal(linked.status, 200);
  const header = linked.headers.getSetCookie().find((c) => c.startsWith('kiki_mentor='));
  assert.match(header, /kiki_mentor=[a-f0-9]{64}/);
  assert.match(header, new RegExp('Max-Age=' + rules.sessionMs / 1000));
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Lax/);
  assert.match(header, /Secure/, 'the public origin is https');
  const cookie = header.split(';')[0];
  assert.equal((await fetch(pub.url + '/mentor-api/dashboard', { headers: { cookie } })).status, 200);
  const out = await post(pub.url + '/mentor-api/logout', {}, { cookie });
  assert.equal(out.status, 204);
  assert.ok(out.headers.getSetCookie().some((c) => c.startsWith('kiki_mentor=;')));
  assert.equal((await fetch(pub.url + '/mentor-api/dashboard', { headers: { cookie } })).status, 401, 'the old cookie no longer works');
});

test('private routes that name a learner need a session, the worker token or the admin password', async () => {
  readyLearner('owner', '+919800005001');
  readyLearner('victim', '+919800005002');
  db.prepare("INSERT INTO words(user_id,word,lang,status,correct_uses) VALUES('victim','secret','English','can_say',3)").run();
  assert.equal((await fetch(priv.url + '/api/words?userId=victim')).status, 401);
  const { makeCallToken } = await import('../services/callLink.js');
  const cookie = (await post(pub.url + '/mentor-api/link', { token: makeCallToken('owner') })).headers.getSetCookie().find((c) => c.startsWith('kiki_mentor=')).split(';')[0];
  const mine = await (await fetch(priv.url + '/api/words?userId=victim', { headers: { cookie } })).json();
  assert.ok(!JSON.stringify(mine).includes('secret'), 'the session learner replaces the id in the query');
  assert.equal((await post(priv.url + '/api/whatsapp/message', { id: 'victim-whatsapp', text: 'hi' })).status, 403);
  assert.equal((await post(priv.url + '/api/whatsapp/message', { id: 'victim-whatsapp', text: 'hi' }, { authorization: 'Bearer rules-test' })).status, 200);
  const admin = await fetch(priv.url + '/api/admin/overview');
  assert.equal(admin.status, 401, 'closed when ADMIN_PASSWORD is not set');
});
