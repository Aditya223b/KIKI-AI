import { Router, raw } from 'express';
import { readFileSync } from 'node:fs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { db, messages, users } from '../db.js';
import { allowance, grantMinutes } from '../services/minutesBank.js';

const pricing = JSON.parse(
  readFileSync(new URL('../config/pricing.json', import.meta.url), 'utf8'),
);
const day = 86400000;
db.exec(`CREATE TABLE IF NOT EXISTS payments (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), option TEXT NOT NULL,
 amount INTEGER NOT NULL, minutes INTEGER NOT NULL, ends_at INTEGER NOT NULL,
 mode TEXT NOT NULL, status TEXT NOT NULL, provider_order TEXT UNIQUE, provider_ref TEXT UNIQUE,
 created_at INTEGER NOT NULL
)`);
const owned = (id, user) =>
  db
    .prepare('SELECT * FROM payments WHERE id=? AND user_id=?')
    .get(id, user.id);
const failure = (status, message) =>
  Object.assign(new Error(message), { status });
function mode() {
  const key = process.env.RAZORPAY_KEY_ID,
    secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key && !secret) return 'demo';
  if (!key?.startsWith('rzp_test_') || !secret)
    throw failure(503, 'Checkout needs a matching pair of Razorpay test keys.');
  return 'razorpay';
}
function offers(user) {
  const now = Date.now(),
    bank = allowance(user);
  const active = bank.mode === 'paid' && bank.expiresAt > now;
  const today = new Date(now + 19800000).toISOString().slice(0, 10);
  const remaining = user.deadline_date
    ? (Date.parse(user.deadline_date) - Date.parse(today)) / day
    : null;
  const days = Math.max(1, remaining ?? user.plan_length_days ?? 7);
  // A deadline, or a practice period the learner picked, is matched by the goal plan.
  const recommended =
    (remaining !== null && remaining >= 0) ||
    (remaining === null && user.plan_length_days)
      ? 'goal'
      : days <= 7
        ? 'week'
        : days <= 30
          ? 'month'
          : days <= 60
            ? 'two_months'
            : 'three_months';
  const category =
    {
      job: 'interview',
      study: 'study',
      personal: 'conversation',
      abroad: 'moving abroad',
    }[user.goal_category] || 'practice';
  return Object.entries(pricing)
    .filter(([key]) => key !== 'topup' || active)
    .map(([id, entry]) => {
      const duration = id === 'goal' ? days : entry.days;
      return {
        id,
        label:
          id === 'goal' ? days + '-day ' + category + ' plan' : entry.label,
        amount: entry.rupees * 100,
        minutes: entry.minutes ?? duration * entry.minutesPerDay,
        endsAt:
          id === 'topup'
            ? bank.expiresAt
            : Math.max(active ? bank.expiresAt : 0, now + duration * day),
        recommended: id === recommended,
      };
    });
}
async function provider(path, body) {
  if (mode() !== 'razorpay') throw failure(503, 'Test gateway unavailable.');
  try {
    const response = await fetch('https://api.razorpay.com/v1/' + path, {
      method: body ? 'POST' : 'GET',
      signal: AbortSignal.timeout(5500),
      headers: {
        Authorization:
          'Basic ' +
          Buffer.from(
            process.env.RAZORPAY_KEY_ID + ':' + process.env.RAZORPAY_KEY_SECRET,
          ).toString('base64'),
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw Error();
    return await response.json();
  } catch {
    throw failure(503, 'Test gateway unavailable. Please retry.');
  }
}
const view = (r) => ({
  id: r.id,
  status: r.status,
  mode: r.mode,
  amount: r.amount,
  minutes: r.minutes,
  endsAt: r.ends_at,
  providerOrder: r.provider_order,
  ...(r.mode === 'razorpay' ? { key: process.env.RAZORPAY_KEY_ID } : {}),
});
const complete = db.transaction((row, user, ref) => {
  const current = owned(row.id, user);
  if (current.status === 'paid') return view(current);
  if (
    current.status !== 'pending' &&
    !(current.mode === 'razorpay' && current.status === 'cancelled')
  )
    throw failure(409, 'This order is closed.');
  if (row.ends_at <= Date.now())
    throw failure(409, 'This quote has expired. Choose a new plan.');
  grantMinutes(user.id, row.minutes, row.ends_at, 'checkout:' + row.id);
  db.prepare("UPDATE payments SET status='paid',provider_ref=? WHERE id=?").run(
    ref,
    row.id,
  );
  messages.add({
    userId: user.id,
    role: 'kiki',
    kind: 'system',
    text: row.minutes + ' practice minutes added. Your plan is ready.',
  });
  return view(owned(row.id, user));
});
const router = Router({ mergeParams: true });
router.use((req, res, next) => {
  if (
    !db
      .prepare('SELECT 1 FROM plans WHERE user_id=? AND page_token=?')
      .get(req.mentor.id, req.params.token)
  )
    return res.sendStatus(403);
  next();
});
const run = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (e) {
    if (!e.status) console.error('[checkout] request failed');
    res
      .status(e.status || 500)
      .json({
        error: e.status ? e.message : 'Checkout interrupted. Please retry.',
      });
  }
};
router.get(
  '/',
  run((req) => ({ mode: mode(), offers: offers(req.mentor) })),
);
router.post(
  '/orders',
  run(async (req) => {
    const { id, option } = req.body || {},
      user = req.mentor;
    if (
      typeof id !== 'string' ||
      !/^[-a-f0-9]{36}$/i.test(id) ||
      typeof option !== 'string'
    )
      throw failure(400, 'Invalid order.');
    const prior = owned(id, user);
    if (!prior && db.prepare('SELECT 1 FROM payments WHERE id=?').get(id))
      throw failure(409,'Order ID unavailable.');
    if (prior) {
      if (prior.option !== option)
        throw failure(409, 'Order option already selected.');
      return view(prior);
    }
    const offer = offers(user).find((item) => item.id === option);
    if (!offer) throw failure(422, 'This option is unavailable.');
    const channel = mode();
    db.prepare(
      'INSERT INTO payments(id,user_id,option,amount,minutes,ends_at,mode,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      user.id,
      option,
      offer.amount,
      offer.minutes,
      offer.endsAt,
      channel,
      channel === 'demo' ? 'pending' : 'creating',
      Date.now(),
    );
    if (channel === 'razorpay') {
      try {
        const order = await provider('orders', {
          amount: offer.amount,
          currency: 'INR',
          receipt: id,
        });
        if (
          !/^order_[a-z0-9]+$/i.test(order.id) ||
          order.amount !== offer.amount ||
          order.currency !== 'INR'
        )
          throw failure(503, 'Invalid gateway order.');
        db.prepare(
          "UPDATE payments SET status='pending',provider_order=? WHERE id=?",
        ).run(order.id, id);
      } catch (e) {
        db.prepare("UPDATE payments SET status='failed' WHERE id=?").run(id);
        throw e;
      }
    }
    return view(owned(id, user));
  }),
);
router.use('/orders/:id', (req, res, next) => {
  req.order = owned(req.params.id, req.mentor);
  if (!req.order) return res.sendStatus(404);
  next();
});
function captured(payment, row) {
  return (
    payment.status === 'captured' &&
    payment.order_id === row.provider_order &&
    payment.currency === 'INR' &&
    payment.amount === row.amount
  );
}
async function reconcile(row, user) {
  if (row.status === 'creating' && Date.now() - row.created_at > 30000) {
    db.prepare(
      "UPDATE payments SET status='failed' WHERE id=? AND status='creating'",
    ).run(row.id);
    return view(owned(row.id, user));
  }
  if (row.mode === 'razorpay' && row.status === 'pending') {
    const data = await provider('orders/' + row.provider_order + '/payments');
    const payment = data.items?.find((p) => captured(p, row));
    if (payment) return complete.immediate(row, user, payment.id);
  }
  return view(row);
}
router.post(
  '/orders/:id/status',
  run((req) => reconcile(req.order, req.mentor)),
);
router.post(
  '/orders/:id/cancel',
  run(async (req) => {
    const latest = await reconcile(req.order, req.mentor);
    if (latest.status === 'pending')
      db.prepare(
        "UPDATE payments SET status='cancelled' WHERE id=? AND status='pending'",
      ).run(latest.id);
    return view(owned(latest.id, req.mentor));
  }),
);
router.post(
  '/orders/:id/confirm',
  run(async (req) => {
    const row = req.order;
    if (row.status === 'paid') return view(row);
    if (row.status !== 'pending') throw failure(409, 'This order is closed.');
    if (row.mode === 'demo')
      return complete.immediate(row, req.mentor, 'demo:' + row.id);
    if (mode() !== 'razorpay') throw failure(503, 'Test gateway unavailable.');
    const {
      razorpay_payment_id: pid,
      razorpay_signature: sig,
      razorpay_order_id: oid,
    } = req.body || {};
    if (
      typeof pid !== 'string' || typeof sig !== 'string' || oid !== row.provider_order ||
      !/^pay_[a-z0-9]+$/i.test(pid || '') ||
      !/^[0-9a-f]{64}$/i.test(sig)
    )
      throw failure(400, 'Invalid payment response.');
    const expected = createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(oid + '|' + pid)
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(sig, 'hex')))
      throw failure(400, 'Invalid payment signature.');
    if (!captured(await provider('payments/' + pid), row))
      throw failure(409, 'Payment awaiting capture. Check status again.');
    return complete.immediate(row, req.mentor, pid);
  }),
);
export const paymentEvents = [
  raw({ type: 'application/json', limit: '128kb' }),
  run(async (req) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    const sig = req.get('X-Razorpay-Signature') || '';
    if (mode() !== 'razorpay' || !secret)
      throw failure(503, 'Test webhook unavailable.');
    if (
      !Buffer.isBuffer(req.body) ||
      !/^[0-9a-f]{64}$/i.test(sig) ||
      !timingSafeEqual(
        createHmac('sha256', secret).update(req.body).digest(),
        Buffer.from(sig, 'hex'),
      )
    )
      throw failure(400, 'Invalid event signature.');
    const event = JSON.parse(req.body.toString());
    if (event.event === 'payment.captured') {
      const p = event.payload?.payment?.entity;
      const row = db
        .prepare(
          "SELECT * FROM payments WHERE provider_order=? AND mode='razorpay'",
        )
        .get(p?.order_id || '');
      if (row && captured(p, row))
        complete.immediate(row, users.get(row.user_id), p.id);
    }
    return { received: true };
  }),
];
export default router;
