import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import express from 'express';

const dir = mkdtempSync(path.join(tmpdir(), 'kiki-dashboard-'));
Object.assign(process.env, {
  DATA_DIR: dir, KIKI_PUBLIC_ORIGIN: 'https://practice.example',
  ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '', SARVAM_API_KEY: '', ELEVENLABS_API_KEY: '',
  RAZORPAY_KEY_ID: 'rzp_test_fixture', RAZORPAY_KEY_SECRET: 'fixture-secret', RAZORPAY_WEBHOOK_SECRET: 'fixture-hook',
});
const { default: mentor } = await import('../routes/mentor.js');
const { paymentEvents } = await import('../routes/checkout.js');
const { db, users, messages } = await import('../db.js');
const { sources } = await import('../services/dashboard.js');
const { scoreCall } = await import('../services/mentorPlan.js');
const { queueDue } = await import('../services/whatsappJourney.js');
const { allowance } = await import('../services/minutesBank.js');

const app = express();
app.post('/mentor-api/payment-events', paymentEvents);
app.use('/mentor-api', mentor);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const url = 'http://127.0.0.1:' + server.address().port + '/mentor-api/';
test.after(async () => { await new Promise((r) => server.close(r)); db.close(); rmSync(dir, { recursive: true, force: true }); });

const send = (route, { method = 'GET', body, cookie = '' } = {}) =>
  fetch(url + route, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });

// A signed-in, onboarded learner with an enrolled WhatsApp number.
async function learner(goal, phone) {
  const res = await send('begin', { method: 'POST', body: { adult: true } });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const id = (await res.json()).user.id;
  db.prepare(`UPDATE users SET mentor_step=6,goal_text=?,goal_category='job',comfort_language='Hindi',
    deadline_date=date('now','+6 days'),preferred_minutes=10 WHERE id=?`).run(goal, id);
  if (phone) {
    db.prepare('INSERT INTO enrollments VALUES(?,?,?)').run(phone, id, Date.now());
    db.prepare("INSERT INTO wa_journey(learner,stage) VALUES(?,'ready')").run(id);
  }
  return { id, cookie, phone };
}
function addCall(userId, lines = ['I work in a school and I teach maths']) {
  const start = new Date(Date.now() - 600000).toISOString(), end = new Date(Date.now() - 300000).toISOString();
  const id = db.prepare('INSERT INTO calls(user_id,started_at,ended_at) VALUES(?,?,?)').run(userId, start, end).lastInsertRowid;
  db.prepare('INSERT INTO mentor_calls(call_id,seconds,state) VALUES(?,?,?)').run(id, 300, '{}');
  db.prepare('INSERT INTO call_minutes(call_id,user_id,plan_id,seconds_limit,seconds_used,practice_day) VALUES(?,?,?,?,?,?)')
    .run(id, userId, null, 300, 300, start.slice(0, 10));
  for (const text of lines) messages.add({ userId, callId: id, role: 'user', text, kind: 'call' });
  messages.add({ userId, callId: id, role: 'kiki', text: 'Lovely! Tell me more.', kind: 'call' });
  return id;
}
const valid = { fluency: 3, grammar: 2, vocabulary: 3, pronunciation: 4, confidence: 4, win: 'I teach maths', newPhrase: 'I am responsible for' };

const a = await learner('Pass my HR interview', '+919800000001');
const b = await learner('Talk to my neighbours abroad', '+919800000002');
const callA = addCall(a.id);

test('dashboard needs a session and only shows the signed-in learner', async () => {
  assert.equal((await send('dashboard')).status, 401);
  assert.equal((await send('dashboard?userId=' + b.id)).status, 401);
  const res = await send('dashboard?userId=' + b.id, { cookie: a.cookie });
  assert.equal(res.status, 200);
  const body = await res.json();
  for (const key of ['status', 'minutes', 'plan', 'progress', 'payments', 'settings', 'memory']) assert.equal(body[key].ok, true, key);
  assert.equal(body.status.data.goal, 'Pass my HR interview');
  assert.equal(body.status.data.planName, 'Free trial');
  assert.equal(body.status.data.daysLeft, 6);
  assert.equal(body.minutes.data.callsTaken, 1);
  assert.equal(body.minutes.data.rolledOver, null);
  assert.ok(body.plan.data.weeks.length >= 1);
  // 6 days to the deadline: clamped to the 7-day minimum.
  assert.equal(body.payments.data.recommended.id, 'deadline');
  assert.equal(body.payments.data.recommended.priceInr, 105);
  assert.equal(body.payments.data.other.id, 'intensive');
  assert.deepEqual(body.payments.data.trial, { callsLeft: 0 });
  assert.equal(body.settings.data.quietStart, '21:30');
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /neighbours abroad/);
  assert.ok(!text.includes(b.id));
  const other = await (await send('dashboard', { cookie: b.cookie })).json();
  assert.equal(other.status.data.goal, 'Talk to my neighbours abroad');
  assert.equal(other.plan.data, null); // no call yet, so no plan yet
  assert.equal(other.payments.data.recommended, null); // and no offer before the first call
  assert.equal(other.payments.data.topup.show, false);
  assert.doesNotMatch(JSON.stringify(other), /HR interview/);
});

test('a failing plan or analysis leaves every other section working', async () => {
  const original = sources.readPlan;
  sources.readPlan = async () => { throw new Error('LLM down'); };
  try {
    const body = await (await send('dashboard', { cookie: a.cookie })).json();
    assert.deepEqual(body.plan, { ok: false });
    const split = await (await send('dashboard?skip=plan', { cookie: a.cookie })).json();
    assert.equal(split.plan, undefined);
    assert.equal(split.minutes.ok, true);
    assert.deepEqual(Object.keys(await (await send('dashboard?only=plan', { cookie: a.cookie })).json()), ['plan']);
    for (const key of ['status', 'minutes', 'payments', 'settings', 'memory', 'progress']) assert.equal(body[key].ok, true, key);
  } finally {
    sources.readPlan = original;
  }
});

test('scores: invalid JSON is retried once then dropped; valid JSON is saved without pronunciation', async () => {
  let calls = 0;
  assert.equal(await scoreCall(callA, { score: async () => (calls++, { fluency: 9, grammar: 'good' }) }), null);
  assert.equal(calls, 2);
  assert.equal(db.prepare('SELECT count(*) n FROM call_scores').get().n, 0);
  calls = 0;
  assert.equal(await scoreCall(callA, { score: async () => { calls++; throw new SyntaxError('bad JSON'); } }), null);
  assert.equal(calls, 2);
  assert.equal(await scoreCall(callA, { score: async () => ({ ...valid, win: 'x'.repeat(121) }) }), null);
  calls = 0;
  const saved = await scoreCall(callA, { score: async () => (calls++ ? valid : { nope: true }) });
  assert.equal(calls, 2);
  assert.equal(saved.fluency, 3);
  const row = db.prepare('SELECT * FROM call_scores WHERE call_id=?').get(callA);
  assert.equal(row.pronunciation, null); // no repeat-after-me in this call
  assert.equal(row.win, 'I teach maths');
  const body = await (await send('dashboard', { cookie: a.cookie })).json();
  assert.equal(body.progress.data.scores.grammar, 2);
  assert.equal(body.progress.data.calls[0].win, 'I teach maths');
  assert.equal(body.progress.data.scoreHistory.length, 1);
});

test('settings validate, and quiet hours and pause hold back unprompted WhatsApp messages', async () => {
  process.env.KIKI_TRIAL_CALLS='2';
  db.prepare('UPDATE calls SET started_at=?,ended_at=? WHERE id=?').run('2026-12-19T03:30:00.000Z','2026-12-19T03:35:00.000Z',callA);
  for (const body of [{ dailyCallTime: '7:30' }, { dailyCallTime: '25:00' }, { quietStart: 'night' }, { paused: 'yes' }, { comfortLanguage: 'Klingon' }])
    assert.equal((await send('settings', { method: 'PATCH', body, cookie: a.cookie })).status, 422, JSON.stringify(body));
  const saved = await (await send('settings', { method: 'PATCH', body: { dailyCallTime: '07:30' }, cookie: a.cookie })).json();
  assert.equal(saved.dailyCallTime, '07:30');
  assert.equal(saved.insideQuietHours, true); // default quiet hours end at 08:00
  // This test is about daily reminders; the trial-ended offer has its own test (payments.test.js).
  db.prepare('UPDATE wa_journey SET trial_notice=1 WHERE learner=?').run(a.id);
  const prompts = () => db.prepare("SELECT count(*) n FROM outbound_notes WHERE type='prompt' AND phone=?").get(a.phone).n;
  const at = (iso) => Date.parse(iso + '+05:30');
  const due = (when, requested = 0, keepDay = false) =>
    db.prepare(`UPDATE wa_journey SET next_at=?,is_requested=?${keepDay ? '' : ',last_prompt=NULL'} WHERE learner=?`).run(when, requested, a.id);
  due(at('2026-12-20T07:30:00'));
  queueDue(at('2026-12-20T07:30:00'));
  assert.equal(prompts(), 0, 'inside quiet hours');
  await send('settings', { method: 'PATCH', body: { quietEnd: '07:00', paused: true }, cookie: a.cookie });
  due(at('2026-12-21T07:30:00'));
  queueDue(at('2026-12-21T07:30:00'));
  assert.equal(prompts(), 0, 'paused');
  due(at('2026-12-21T23:00:00'), 1); // "call me at 11 PM": asked for, so it goes through
  queueDue(at('2026-12-21T23:00:00'));
  assert.equal(prompts(), 1);
  db.prepare("DELETE FROM outbound_notes WHERE type='prompt'").run();
  await send('settings', { method: 'PATCH', body: { paused: false }, cookie: a.cookie });
  due(at('2026-12-22T07:30:00'));
  queueDue(at('2026-12-22T07:30:00'));
  assert.equal(prompts(), 1);
  due(at('2026-12-22T07:40:00'), 0, true);
  queueDue(at('2026-12-22T07:40:00'));
  assert.equal(prompts(), 1, 'one unprompted message a day');
  const view = await (await send('dashboard', { cookie: a.cookie })).json();
  assert.deepEqual(
    { t: view.settings.data.dailyCallTime, e: view.settings.data.quietEnd, p: view.settings.data.paused },
    { t: '07:30', e: '07:00', p: false },
  );
});

test('a duplicate payment webhook credits minutes once', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  db.prepare(`INSERT INTO payments(id,user_id,option,amount,minutes,ends_at,mode,status,provider_order,created_at)
    VALUES(?,?,?,?,?,?,'razorpay','pending','order_dup',?)`).run(id, b.id, 'week', 14900, 70, Date.now() + 7 * 86400000, Date.now());
  const event = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_dup', order_id: 'order_dup', status: 'captured', currency: 'INR', amount: 14900 } } } });
  const sig = createHmac('sha256', 'fixture-hook').update(event).digest('hex');
  for (let i = 0; i < 2; i++) {
    const r = await fetch(url + 'payment-events', { method: 'POST', headers: { 'content-type': 'application/json', 'X-Razorpay-Signature': sig }, body: event });
    assert.equal(r.status, 200);
  }
  assert.equal(allowance(users.get(b.id)).balanceSeconds, 70 * 60);
  assert.equal(db.prepare("SELECT count(*) n FROM minute_credits WHERE reference=?").get('checkout:' + id).n, 1);
  const pay = (await (await send('dashboard', { cookie: b.cookie })).json()).payments.data;
  assert.equal(pay.receipts[0].paymentId, 'pay_dup');
  assert.equal(pay.receipts[0].amountInr, 149);
  assert.equal(pay.active.plan, '1 week');
});

test('"Send me a link" answers the same for registered and unknown numbers', async () => {
  const known = await send('login-link', { method: 'POST', body: { phone: a.phone } });
  const unknown = await send('login-link', { method: 'POST', body: { phone: '+919811111111' } });
  assert.equal(known.status, 202);
  assert.equal(unknown.status, 202);
  assert.deepEqual(await known.json(), await unknown.json());
  assert.equal((await send('login-link', { method: 'POST', body: { phone: '12345' } })).status, 400);
  const notes = db.prepare("SELECT phone,payload FROM outbound_notes WHERE type='link'").all();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].phone, a.phone);
  // The link is made when the worker sends the note, so it lasts the full hour from then.
  assert.match(notes[0].payload, /\{\{link:me\}\}$/);
  for (let i = 0; i < 3; i++) await send('login-link', { method: 'POST', body: { phone: '+919822222222' } });
  assert.equal((await send('login-link', { method: 'POST', body: { phone: '+919822222222' } })).status, 429);
});

test('policies are public and show draft items', async () => {
  const body = await (await send('policies')).json();
  const items = body.sections.flatMap((s) => s.items);
  assert.ok(items.some((i) => i.draft && /refund/i.test(i.text)));
  assert.ok(items.some((i) => /14416/.test(i.text)));
  assert.ok(!items.some((i) => /\{\w+\}/.test(i.text)));
});

test('DELETE /me removes every row about the learner and the session', async () => {
  db.prepare(`INSERT INTO payments(id,user_id,option,amount,minutes,ends_at,mode,status,provider_ref,created_at)
    VALUES('00000000-0000-4000-8000-000000000002',?,'topup',4900,30,?,'demo','paid','demo:x',?)`).run(a.id, Date.now() + 86400000, Date.now());
  db.prepare('INSERT INTO memory_facts(user_id,fact) VALUES(?,?)').run(a.id, 'Works at a school');
  const res = await send('me', { method: 'DELETE', cookie: a.cookie });
  assert.equal(res.status, 204);
  assert.match(res.headers.get('set-cookie'), /kiki_mentor=;/);
  assert.equal((await send('dashboard', { cookie: a.cookie })).status, 401);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'learner_transcripts%'").all();
  for (const { name } of tables) {
    // wa_forget holds only the id, until the WhatsApp worker confirms it wiped its own rows.
    if (name === 'wa_forget') continue;
    for (const { name: col } of db.prepare(`PRAGMA table_info("${name}")`).all()) {
      const hit = db.prepare(`SELECT count(*) n FROM "${name}" WHERE "${col}" IN (?,?)`).get(a.id, a.phone).n;
      assert.equal(hit, 0, name + '.' + col);
    }
  }
  assert.equal(db.prepare('SELECT amount FROM payments_anonymised WHERE provider_ref=?').get('demo:x').amount, 4900);
  assert.equal((await send('dashboard', { cookie: b.cookie })).status, 200); // B is untouched
});
