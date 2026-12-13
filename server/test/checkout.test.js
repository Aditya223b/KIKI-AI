import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHmac } from 'node:crypto';
import express from 'express';

test('checkout ownership, cancellation, concurrent demo credits, signed test gateway and recovery', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kiki-checkout-'));
  Object.assign(process.env, {
    DATA_DIR: dir,
    RAZORPAY_KEY_ID: '',
    RAZORPAY_KEY_SECRET: '',
    RAZORPAY_WEBHOOK_SECRET: '',
  });
  const { default: mentor } = await import('../routes/mentor.js');
  const { paymentEvents } = await import('../routes/checkout.js');
  const { db, users } = await import('../db.js');
  const { allowance } = await import('../services/minutesBank.js');
  const app = express()
    .post('/mentor-api/payment-events', paymentEvents)
    .use('/mentor-api', mentor);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/mentor-api';
  const network = global.fetch;
  t.after(async () => {
    global.fetch = network;
    await new Promise((r) => server.close(r));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function request(url, body, cookie = '') {
    return network(url, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  async function learner() {
    const begin = await request(base + '/begin', { adult: true });
    const cookie = begin.headers.get('set-cookie').split(';')[0],
      user = (await begin.json()).user;
    const token = randomUUID();
    db.prepare(
      'UPDATE users SET goal_category=?,plan_length_days=? WHERE id=?',
    ).run('job', 10, user.id);
    db.prepare(
      'INSERT INTO plans(user_id,page_token,created_at) VALUES(?,?,?)',
    ).run(user.id, token, new Date().toISOString());
    return {
      cookie,
      user: users.get(user.id),
      url: base + '/plans/' + token + '/checkout',
    };
  }
  const [a, b] = await Promise.all([learner(), learner()]);
  const order = async (u, option = 'week', id = randomUUID()) =>
    request(
      u.url + '/orders',
      { option, id, amount: 1, minutes: 99999 },
      u.cookie,
    );
  const action = async (u, id, verb, payload = {}) =>
    request(u.url + '/orders/' + id + '/' + verb, payload, u.cookie);
  assert.equal((await request(a.url)).status, 401);
  assert.equal((await request(a.url, null, b.cookie)).status, 403);
  assert.equal((await order(a, 'topup')).status, 422);
  const cancelled = await (await order(a)).json();
  assert.equal(
    (await (await action(a, cancelled.id, 'cancel')).json()).status,
    'cancelled',
  );
  assert.equal((await action(a, cancelled.id, 'confirm')).status, 409);
  assert.equal(allowance(a.user).mode, 'trial');
  const id = randomUUID();
  const results = await Promise.all([
    order(a, 'week', id),
    order(a, 'week', id),
    order(b, 'month'),
  ]);
  const [first, retry, second] = await Promise.all(
    results.map((r) => r.json()),
  );
  assert.deepEqual(first, retry);
  assert.equal(first.amount, 14900);
  assert.equal((await action(b, id, 'confirm')).status, 404);
  await Promise.all([
    action(a, id, 'confirm'),
    action(a, id, 'confirm'),
    action(b, second.id, 'confirm'),
  ]);
  assert.equal((await (await action(a, id, 'status')).json()).status, 'paid');
  assert.equal(allowance(a.user).balanceSeconds, 70 * 60);
  assert.equal(allowance(b.user).balanceSeconds, 300 * 60);
  const topup = await (await order(a, 'topup')).json();
  await action(a, topup.id, 'confirm');
  assert.equal(allowance(a.user).expiresAt, first.endsAt);
  assert.equal(allowance(a.user).balanceSeconds, 100 * 60);

  Object.assign(process.env, {
    RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'fixture-secret',
    RAZORPAY_WEBHOOK_SECRET: 'fixture-hook',
  });
  let paid = false,
    remoteAmount;
  const payment = () => ({
    id: 'pay_fixture',
    order_id: 'order_fixture',
    amount: remoteAmount,
    currency: 'INR',
    status: paid ? 'captured' : 'authorized',
  });
  global.fetch = async (url, opts) => {
    assert.ok(url.startsWith('https://api.razorpay.com/'));
    if (url.endsWith('/orders')) {
      remoteAmount = JSON.parse(opts.body).amount;
      return Response.json({
        id: 'order_fixture',
        currency: 'INR',
        amount: remoteAmount,
      });
    }
    if (url.endsWith('/payments')) return Response.json({ items: [payment()] });
    return Response.json(payment());
  };
  const external = await (await order(a, 'week')).json();
  const proof = {
    razorpay_order_id: 'order_fixture',
    razorpay_payment_id: 'pay_fixture',
    razorpay_signature: '0'.repeat(64),
  };
  assert.equal((await action(a, external.id, 'confirm', proof)).status, 400);
  proof.razorpay_signature = createHmac('sha256', 'fixture-secret')
    .update('order_fixture|pay_fixture')
    .digest('hex');
  assert.equal((await action(a, external.id, 'confirm', proof)).status, 409);
  paid = true;
  // A verified browser confirm, a status check and a success redirect never credit: only the webhook.
  const before = allowance(a.user).balanceSeconds;
  const confirmed = await action(a, external.id, 'confirm', proof);
  assert.equal(confirmed.status, 200);
  const shown = await confirmed.json();
  assert.equal(shown.status, 'pending');
  assert.equal(shown.captured, true);
  assert.equal((await (await action(a, external.id, 'status')).json()).status, 'pending');
  assert.equal(allowance(a.user).balanceSeconds, before);
  const event = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: payment() } },
  });
  const hook = (sig) =>
    network(base + '/payment-events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Razorpay-Signature': sig,
      },
      body: event,
    });
  assert.equal((await hook('0'.repeat(64))).status, 400);
  const signature = createHmac('sha256', 'fixture-hook')
    .update(event)
    .digest('hex');
  for (const response of await Promise.all([
    hook(signature),
    hook(signature),
    action(a, external.id, 'confirm', proof),
    action(a, external.id, 'status'),
  ]))
    assert.equal(response.status, 200);
  assert.equal(allowance(a.user).balanceSeconds, 170 * 60);
  assert.equal((await (await action(a, external.id, 'status')).json()).status, 'paid');
  // The same payment id again (a retried webhook) credits nothing more.
  assert.equal((await hook(signature)).status, 200);
  assert.equal(allowance(a.user).balanceSeconds, 170 * 60);
  assert.equal(db.prepare("SELECT count(*) AS n FROM payment_events WHERE payment_id='pay_fixture'").get().n, 1);
  process.env.RAZORPAY_KEY_ID = 'rzp_live_fixture';
  assert.equal((await request(a.url, null, a.cookie)).status, 503);
});
