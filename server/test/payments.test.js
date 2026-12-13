import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import express from 'express';

const dir = mkdtempSync(path.join(tmpdir(), 'kiki-payments-'));
Object.assign(process.env, {
  DATA_DIR: dir, KIKI_PUBLIC_ORIGIN: 'https://practice.example',
  ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '', SARVAM_API_KEY: '', ELEVENLABS_API_KEY: '',
  RAZORPAY_KEY_ID: 'rzp_test_fixture', RAZORPAY_KEY_SECRET: 'fixture-secret', RAZORPAY_WEBHOOK_SECRET: 'fixture-hook',
});
const { default: mentor } = await import('../routes/mentor.js');
const { paymentEvents } = await import('../routes/checkout.js');
const { db, users } = await import('../db.js');
const { quotePlans } = await import('../services/quotes.js');
const { allowance, topupWindow } = await import('../services/minutesBank.js');
const { queueOffers } = await import('../services/whatsappJourney.js');

const day = 86400000;
const indiaDate = (t) => new Date(t + 19800000).toISOString().slice(0, 10);
const inDays = (n, now = Date.now()) => indiaDate(now + n * day);
const endOfDay = (date) => Date.parse(date + 'T00:00:00+05:30') + day;

test('quotes: price, minutes and expiry follow the deadline', () => {
  const now = Date.parse('2026-12-13T10:00:00+05:30');
  const twelve = quotePlans({ deadline_date: '2026-12-25', preferred_minutes: 10 }, now);
  const plan = twelve.plans.find((p) => p.id === 'deadline');
  assert.deepEqual([plan.days, plan.priceInr, plan.minutes, plan.minutesPerDay, plan.perDayInr], [12, 180, 120, 10, 15]);
  assert.equal(plan.expiresAt, endOfDay('2026-12-25'));
  assert.equal(plan.lastDay, '2026-12-25');
  const intense = twelve.plans.find((p) => p.id === 'intensive');
  assert.deepEqual([intense.days, intense.priceInr, intense.minutes], [12, 264, 180]);
  assert.equal(twelve.recommended, 'deadline');

  const three = quotePlans({ deadline_date: '2026-12-16', preferred_minutes: 10 }, now);
  assert.deepEqual([three.plans[0].days, three.plans[0].priceInr, three.plans[0].minutes], [7, 105, 70]);
  assert.equal(three.plans[0].expiresAt, endOfDay('2026-12-20')); // clamped: today + 7 days
  assert.equal(three.recommended, 'deadline');
  assert.equal(quotePlans({ deadline_date: '2026-12-16', preferred_minutes: 15 }, now).recommended, 'intensive');
  assert.equal(quotePlans({ deadline_date: '2026-12-25', preferred_minutes: 15 }, now).recommended, 'deadline');
  assert.equal(quotePlans({ deadline_date: '2027-06-01' }, now).plans[0].days, 60); // clamped to the maximum

  for (const user of [{ deadline_date: null }, { deadline_date: '2026-12-01' }]) {
    const q = quotePlans(user, now);
    assert.equal(q.recommended, 'month30');
    assert.equal(q.deadline, null);
    const [month, intensive] = q.plans;
    assert.deepEqual([month.id, month.priceInr, month.days, month.minutes], ['month30', 349, 30, 300]);
    assert.deepEqual([intensive.id, intensive.days, intensive.priceInr], ['intensive', 30, 660]);
  }
});

const app = express();
app.post('/mentor-api/payment-events', paymentEvents);
app.use('/mentor-api', mentor);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const base = 'http://127.0.0.1:' + server.address().port + '/mentor-api/';
const network = global.fetch;
let orders = 0;
global.fetch = async (url, opts) => {
  if (String(url) === 'https://api.razorpay.com/v1/orders')
    return Response.json({ id: 'order_t' + ++orders, amount: JSON.parse(opts.body).amount, currency: 'INR' });
  return network(url, opts);
};
test.after(async () => {
  global.fetch = network;
  await new Promise((r) => server.close(r));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
const send = (route, body, cookie, method = body ? 'POST' : 'GET') =>
  network(base + route, { method, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });

// A learner with a plan page (so checkout works), an enrolled phone and optional trial calls.
async function learner({ deadlineDays = 12, minutes = 10, trialEndedDaysAgo = null, phone } = {}) {
  const res = await send('begin', { adult: true });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const id = (await res.json()).user.id;
  db.prepare("UPDATE users SET mentor_step=6,goal_category='job',deadline_date=?,preferred_minutes=?,call_time='07:30' WHERE id=?")
    .run(deadlineDays === null ? null : inDays(deadlineDays), minutes, id);
  const token = randomUUID().replace(/-/g, '').padEnd(48, '0').slice(0, 48);
  db.prepare('INSERT INTO plans(user_id,page_token,created_at) VALUES(?,?,?)').run(id, token, new Date().toISOString());
  if (phone) db.prepare('INSERT INTO enrollments VALUES(?,?,?)').run(phone, id, Date.now());
  if (trialEndedDaysAgo !== null)
    for (let i = 0; i < 2; i++) {
      const end = Date.now() - trialEndedDaysAgo * day - (1 - i) * 3600000;
      const call = db.prepare('INSERT INTO calls(user_id,started_at,ended_at) VALUES(?,?,?)')
        .run(id, new Date(end - 300000).toISOString(), new Date(end).toISOString()).lastInsertRowid;
      db.prepare('INSERT INTO call_minutes(call_id,user_id,plan_id,seconds_limit,seconds_used,practice_day) VALUES(?,?,NULL,300,300,?)')
        .run(call, id, indiaDate(end));
    }
  return { id, cookie, checkout: 'plans/' + token + '/checkout', phone };
}
const order = (who, body) => send(who.checkout + '/orders', { id: randomUUID(), ...body }, who.cookie);
const row = (id) => db.prepare('SELECT * FROM payments WHERE id=?').get(id);
async function webhook(payment) {
  const event = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: 'pay_' + payment.provider_order.slice(6), order_id: payment.provider_order, status: 'captured', currency: 'INR', amount: payment.amount } } },
  });
  const r = await network(base + 'payment-events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Razorpay-Signature': createHmac('sha256', 'fixture-hook').update(event).digest('hex') },
    body: event,
  });
  assert.equal(r.status, 200);
}

test('a tampered price from the browser is ignored; the server quote is stored and charged', async () => {
  const who = await learner({ deadlineDays: 12 });
  const menu = await (await send(who.checkout, null, who.cookie)).json();
  assert.deepEqual(menu.offers.map((o) => o.id), ['deadline', 'intensive']);
  assert.ok(!menu.offers.some((o) => o.id === 'week')); // legacy packs only when asked for
  assert.equal((await (await send(who.checkout + '?option=week', null, who.cookie)).json()).offers.at(-1).id, 'week');
  const res = await order(who, { option: 'deadline', amount: 100, priceInr: 1, days: 400, minutes: 99999, minutesPerDay: 500 });
  assert.equal(res.status, 200);
  const stored = row((await res.json()).id);
  assert.deepEqual([stored.amount, stored.days, stored.minutes, stored.minutes_per_day, stored.kind], [18000, 12, 120, 10, 'plan']);
  assert.equal(stored.ends_at, endOfDay(inDays(12)));
  assert.equal((await order(who, { option: 'month30-cheap' })).status, 422);
});

test('a duplicate webhook credits once, exactly the stored quote, and sends one WhatsApp message', async () => {
  const who = await learner({ deadlineDays: 12, phone: '+919800000101' });
  const stored = row((await (await order(who, { option: 'deadline' })).json()).id);
  await webhook(stored);
  await webhook(stored);
  assert.equal(db.prepare('SELECT count(*) n FROM minute_credits WHERE reference=?').get('checkout:' + stored.id).n, 1);
  const bank = allowance(users.get(who.id));
  assert.equal(bank.planSeconds, stored.minutes * 60);
  assert.equal(bank.minutesPerDay, 10);
  assert.equal(bank.dailyLimitSeconds, 600);
  assert.equal(bank.expiresAt, stored.ends_at);
  assert.equal(row(stored.id).status, 'paid');
  const notes = db.prepare("SELECT payload FROM outbound_notes WHERE type='payment' AND phone=?").all(who.phone);
  assert.equal(notes.length, 1);
  assert.match(notes[0].payload, /^Payment received ✅ Practice until your deadline: 120 minutes, 10 min a day until .+\. I’ll ask to call you daily at 07:30\.$/);
});

test('top-up: refused with no plan after the 7-day grace, allowed in the grace and with a plan', async () => {
  const late = await learner({ trialEndedDaysAgo: 8 });
  assert.equal(topupWindow(users.get(late.id)).allowed, false);
  assert.ok(!(await (await send(late.checkout, null, late.cookie)).json()).offers.some((o) => o.id === 'topup20'));
  assert.equal((await order(late, { option: 'topup20' })).status, 422);

  const grace = await learner({ trialEndedDaysAgo: 2 });
  assert.equal(allowance(users.get(grace.id)).reason, 'trial_used');
  const graceTopup = row((await (await order(grace, { option: 'topup20' })).json()).id);
  assert.deepEqual([graceTopup.amount, graceTopup.minutes, graceTopup.kind], [4900, 20, 'topup']);
  await webhook(graceTopup);
  const graceBank = allowance(users.get(grace.id));
  assert.equal(graceBank.topupSeconds, 1200);
  assert.equal(graceBank.reason, null);

  const planned = await learner({ deadlineDays: 12 });
  await webhook(row((await (await order(planned, { option: 'deadline' })).json()).id));
  const topup = row((await (await order(planned, { option: 'topup20' })).json()).id);
  await webhook(topup);
  // Use up today's 10-minute cap: the top-up still allows practice, and the cap is unchanged.
  const call = db.prepare('INSERT INTO calls(user_id,started_at,ended_at) VALUES(?,?,?)')
    .run(planned.id, new Date(Date.now() - 700000).toISOString(), new Date(Date.now() - 100000).toISOString()).lastInsertRowid;
  const plan = db.prepare('SELECT id FROM minute_plans WHERE user_id=?').get(planned.id).id;
  db.prepare('INSERT INTO call_minutes(call_id,user_id,plan_id,seconds_limit,seconds_used,practice_day) VALUES(?,?,?,900,600,?)')
    .run(call, planned.id, plan, indiaDate(Date.now()));
  const bank = allowance(users.get(planned.id));
  assert.equal(bank.dailyLimitSeconds, 600);
  assert.equal(bank.topupSeconds, 1200);
  assert.equal(bank.planSeconds, 120 * 60 - 600);
  assert.equal(bank.reason, null);
  assert.ok(bank.maxSeconds > 0);
  assert.equal(bank.expiresAt, endOfDay(inDays(12))); // a top-up never extends the plan
});

test('WhatsApp offers: one unpaid-plan reminder and one renewal reminder, inside the unprompted limits', async () => {
  const offers = (phone) => db.prepare("SELECT payload FROM outbound_notes WHERE type='offer' AND phone=?").all(phone).map((r) => r.payload);
  const journey = (who) => db.prepare("INSERT INTO wa_journey(learner,stage) VALUES(?,'ready')").run(who.id);
  const noon = Date.parse(indiaDate(Date.now()) + 'T12:00:00+05:30');

  const fresh = await learner({ phone: '+919800000201' }); // no call yet: never an offer
  journey(fresh);
  const ended = await learner({ trialEndedDaysAgo: 1, phone: '+919800000202' });
  journey(ended);
  db.prepare('UPDATE wa_journey SET paused=1 WHERE learner=?').run(ended.id);
  queueOffers(noon);
  assert.equal(offers(ended.phone).length, 0, 'paused');
  db.prepare('UPDATE wa_journey SET paused=0 WHERE learner=?').run(ended.id);
  queueOffers(noon - 12 * 3600000 + 3600000); // 1 AM: quiet hours
  assert.equal(offers(ended.phone).length, 0, 'quiet hours');
  queueOffers(noon);
  queueOffers(noon + day);
  assert.deepEqual(offers(fresh.phone), []);
  assert.equal(offers(ended.phone).length, 1);
  assert.match(offers(ended.phone)[0], /Fancy another chat over a coffee\? Plans start at ₹15 a day: \{\{link:me#plans\}\}$/);

  // A plan ending in under 2 days gets one reminder quoting the 30-day plan (its deadline is
  // within the plan), and none on later days.
  const renew = await learner({ deadlineDays: 1, phone: '+919800000203' });
  journey(renew);
  await webhook(row((await (await order(renew, { option: 'deadline' })).json()).id)); // clamped: 7 days
  const ends = db.prepare('SELECT ends_at FROM minute_plans WHERE user_id=?').get(renew.id).ends_at;
  queueOffers(ends - 3 * day);
  assert.equal(offers(renew.phone).length, 0, 'too early');
  // Today's one unprompted message already went out.
  db.prepare("INSERT INTO outbound_log(learner,kind,sent_at,reason,unprompted,status,india_day) VALUES(?,'daily_checkin',?,'test',1,'queued',?)")
    .run(renew.id, ends - day - 11 * 3600000, indiaDate(ends - day - 10 * 3600000));
  queueOffers(ends - day - 10 * 3600000); // 2 PM, outside quiet hours
  assert.equal(offers(renew.phone).length, 0, 'already had an unprompted message today');
  queueOffers(ends - 12 * 3600000);
  queueOffers(ends - 6 * 3600000);
  const sent = offers(renew.phone);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /30 days of practice: 30 days · 10 min a day · ₹349/);
  assert.match(sent[0], /nothing renews by itself/);
});
