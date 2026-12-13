// Rules layer, part 5: payments. Minutes come only from a verified webhook, once per payment id,
// at the stored quote; refunds are admin-only and follow the days and minutes-used rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiki-rules-pay-'));
Object.assign(process.env, {
  DATA_DIR: dir, ADMIN_PASSWORD: 'admin-test', KIKI_WORKER_TOKEN: 'pay-test',
  RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', RAZORPAY_WEBHOOK_SECRET: '',
  ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '',
});
await import('../routes/enrollment.js');
const { paymentEvents } = await import('../routes/checkout.js');
const { default: admin } = await import('../routes/admin.js');
const { db, users } = await import('../db.js');
const { allowance, grantMinutes } = await import('../services/minutesBank.js');
const { refundCheck } = await import('../services/payments.js');
const { rules } = await import('../services/policy.js');

const app = express();
app.post('/payment-events', paymentEvents);
app.use('/api/admin', express.json(), admin);
let server, base;
const network = global.fetch;
test.before(async () => {
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  global.fetch = network;
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const day = 86400000;
let seq = 0;
function learner(id) {
  users.create(id);
  db.prepare('INSERT INTO enrollments VALUES (?,?,?)').run('+9198300' + String(seq++).padStart(5, '0'), id, 0);
  return users.get(id);
}
// A paid order as the webhook leaves it: the stored quote, credited once.
function paid(user, { minutes = 100, paidAgo = 0, mode = 'demo', ref } = {}) {
  const id = randomUUID(), now = Date.now(), paidAt = now - paidAgo;
  db.prepare(
    "INSERT INTO payments(id,user_id,option,amount,minutes,ends_at,mode,status,created_at,provider_ref,paid_at,kind) VALUES(?,?,?,?,?,?,?,'paid',?,?,?,'plan')",
  ).run(id, user.id, 'week', 19900, minutes, now + 30 * day, mode, paidAt, ref || 'demo:' + id, paidAt);
  grantMinutes(user.id, minutes, now + 30 * day, 'checkout:' + id, paidAt, { minutesPerDay: 30 });
  return db.prepare('SELECT * FROM payments WHERE id=?').get(id);
}
// A finished call that used `seconds` of the learner's plan.
function practise(user, seconds) {
  const plan = db.prepare('SELECT id FROM minute_plans WHERE user_id=? ORDER BY id DESC').get(user.id);
  const started = new Date(Date.now() + 1000);
  const call = db.prepare('INSERT INTO calls(user_id,started_at,ended_at) VALUES(?,?,?)').run(user.id, started.toISOString(), new Date(started.getTime() + seconds * 1000).toISOString()).lastInsertRowid;
  db.prepare('INSERT INTO call_minutes(call_id,user_id,plan_id,seconds_limit,seconds_used,practice_day) VALUES(?,?,?,?,?,?)').run(
    call, user.id, plan.id, seconds, seconds, started.toISOString().slice(0, 10),
  );
}
const refund = (id, key = 'admin-test') =>
  network(base + '/api/admin/payments/' + id + '/refund', { method: 'POST', headers: { 'x-admin-key': key } });

test('the webhook rejects a forged signature and credits a payment id only once, at the stored quote', async () => {
  Object.assign(process.env, { RAZORPAY_KEY_ID: 'rzp_test_rules', RAZORPAY_KEY_SECRET: 'rules-secret', RAZORPAY_WEBHOOK_SECRET: 'rules-hook' });
  const u = learner('hook-learner');
  const id = randomUUID();
  db.prepare(
    "INSERT INTO payments(id,user_id,option,amount,minutes,ends_at,mode,status,created_at,provider_order,minutes_per_day,kind) VALUES(?,?,?,?,?,?,'razorpay','pending',?,?,?,'plan')",
  ).run(id, u.id, 'week', 19900, 70, Date.now() + 7 * day, Date.now(), 'order_rules', 10);
  // The event claims more money and minutes than the quote: only the stored quote is credited.
  const entity = { id: 'pay_rules', order_id: 'order_rules', amount: 19900, currency: 'INR', status: 'captured', minutes: 9999 };
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity } } });
  const send = (sig, payload = body) =>
    network(base + '/payment-events', { method: 'POST', headers: { 'content-type': 'application/json', 'X-Razorpay-Signature': sig }, body: payload });
  assert.equal((await send('0'.repeat(64))).status, 400);
  assert.equal((await send(createHmac('sha256', 'wrong-secret').update(body).digest('hex'))).status, 400);
  assert.equal(allowance(u).balanceSeconds, 0);
  const good = createHmac('sha256', 'rules-hook').update(body).digest('hex');
  const results = await Promise.all([send(good), send(good), send(good)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
  assert.equal(allowance(u).balanceSeconds, 70 * 60);
  assert.equal(db.prepare('SELECT count(*) n FROM payment_events WHERE payment_id=?').get('pay_rules').n, 1);
  // A different amount than the quote is not credited.
  const other = randomUUID();
  db.prepare(
    "INSERT INTO payments(id,user_id,option,amount,minutes,ends_at,mode,status,created_at,provider_order,kind) VALUES(?,?,?,?,?,?,'razorpay','pending',?,?,'plan')",
  ).run(other, u.id, 'week', 19900, 70, Date.now() + 7 * day, Date.now(), 'order_cheap');
  const cheap = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { ...entity, id: 'pay_cheap', order_id: 'order_cheap', amount: 100 } } } });
  assert.equal((await send(createHmac('sha256', 'rules-hook').update(cheap).digest('hex'), cheap)).status, 200);
  assert.equal(db.prepare('SELECT status FROM payments WHERE id=?').get(other).status, 'pending');
  Object.assign(process.env, { RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', RAZORPAY_WEBHOOK_SECRET: '' });
});

test('refund is admin-only', async () => {
  const p = paid(learner('admin-only'));
  assert.equal((await refund(p.id, 'nope')).status, 401);
  assert.equal((await refund(p.id, '')).status, 401);
  assert.equal(db.prepare('SELECT status FROM payments WHERE id=?').get(p.id).status, 'paid');
});

test(`refund: under ${rules.refundMaxUsedPercent}% used within ${rules.refundDays} days is allowed; 15% used or too late is refused`, async () => {
  // 15 of 100 minutes used: refused.
  const heavy = learner('heavy');
  const p15 = paid(heavy);
  practise(heavy, 15 * 60);
  assert.equal(refundCheck(p15).usedPercent, 15);
  const r15 = await refund(p15.id);
  assert.equal(r15.status, 409);
  assert.equal((await r15.json()).error, 'too_much_used');

  // Exactly at the limit is still refused ("under").
  const edge = learner('edge');
  const p10 = paid(edge);
  practise(edge, 10 * 60);
  assert.equal((await refund(p10.id)).status, 409);

  // 8 days after paying: refused even with nothing used.
  const late = paid(learner('late'), { paidAgo: (rules.refundDays + 1) * day });
  const rLate = await refund(late.id);
  assert.equal(rLate.status, 409);
  assert.equal((await rLate.json()).error, 'too_late');

  // 5 of 100 minutes used, 6 days in: refunded. Minutes left are removed, a WhatsApp note queued.
  const light = learner('light');
  const p5 = paid(light, { paidAgo: (rules.refundDays - 1) * day });
  practise(light, 5 * 60);
  assert.equal(allowance(light).balanceSeconds, 95 * 60);
  const before = db.prepare('SELECT count(*) n FROM outbound_notes').get().n;
  const r5 = await refund(p5.id);
  assert.equal(r5.status, 200);
  const body = await r5.json();
  assert.equal(body.status, 'refunded');
  assert.equal(body.removedSeconds, 95 * 60);
  assert.equal(body.providerRef, 'demo:' + p5.id);
  const row = db.prepare('SELECT * FROM payments WHERE id=?').get(p5.id);
  assert.equal(row.status, 'refunded');
  assert.ok(row.refunded_at);
  assert.equal(allowance(light).balanceSeconds, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM outbound_notes').get().n, before + 1);
  assert.match(db.prepare('SELECT payload FROM outbound_notes ORDER BY id DESC').get().payload, /Refund done/);
  assert.equal(db.prepare("SELECT kind FROM outbound_log WHERE learner='light' ORDER BY id DESC").get().kind, 'refund');
  // Twice is refused.
  assert.equal((await refund(p5.id)).status, 409);
});

test('refund in Razorpay test mode calls the gateway refund API for the payment', async () => {
  Object.assign(process.env, { RAZORPAY_KEY_ID: 'rzp_test_rules', RAZORPAY_KEY_SECRET: 'rules-secret' });
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body || 'null') });
    return Response.json({ id: 'rfnd_rules', status: 'processed' });
  };
  const u = learner('gateway');
  const p = paid(u, { mode: 'razorpay', ref: 'pay_gateway' });
  const r = await refund(p.id);
  global.fetch = network;
  Object.assign(process.env, { RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '' });
  assert.equal(r.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.razorpay.com/v1/payments/pay_gateway/refund');
  assert.equal(calls[0].body.amount, 19900);
  assert.equal(db.prepare('SELECT provider_ref FROM refunds WHERE payment=?').get(p.id).provider_ref, 'rfnd_rules');
  assert.equal(allowance(u).balanceSeconds, 0);
});

test('admin payment list shows whether each payment can be refunded', async () => {
  const res = await network(base + '/api/admin/payments', { headers: { 'x-admin-key': 'admin-test' } });
  assert.equal(res.status, 200);
  const { payments } = await res.json();
  assert.ok(payments.some((p) => p.refund?.reason === 'too_much_used'));
  assert.ok(payments.some((p) => p.status === 'refunded'));
});
