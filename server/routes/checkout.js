import { Router, raw } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { db, messages, users } from '../db.js';
import { allowance, grantMinutes, topupWindow } from '../services/minutesBank.js';
import { offers as priced, planLabel } from '../services/quotes.js';
import { queueLearnerNote } from '../services/whatsappJourney.js';

db.exec(`CREATE TABLE IF NOT EXISTS payments (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), option TEXT NOT NULL,
 amount INTEGER NOT NULL, minutes INTEGER NOT NULL, ends_at INTEGER NOT NULL,
 mode TEXT NOT NULL, status TEXT NOT NULL, provider_order TEXT UNIQUE, provider_ref TEXT UNIQUE,
 created_at INTEGER NOT NULL
)`);
// The quote each order was priced at, so the webhook credits exactly what was paid for.
{
  const cols = new Set(db.prepare('PRAGMA table_info(payments)').all().map((c) => c.name));
  if (!cols.has('days')) db.exec('ALTER TABLE payments ADD COLUMN days INTEGER');
  if (!cols.has('minutes_per_day')) db.exec('ALTER TABLE payments ADD COLUMN minutes_per_day INTEGER');
  if (!cols.has('kind')) db.exec("ALTER TABLE payments ADD COLUMN kind TEXT NOT NULL DEFAULT 'plan'");
}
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
// Priced on the server now (services/quotes.js). Never from the browser.
function offers(user, asked) {
  const now = Date.now();
  return priced(user, now, allowance(user, now), topupWindow(user, now), asked);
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
  grantMinutes(user.id, row.minutes, row.ends_at, 'checkout:' + row.id, Date.now(), {
    minutesPerDay: row.minutes_per_day ?? null,
    kind: row.kind === 'topup' || row.option === 'topup' ? 'topup' : 'plan',
  });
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
  queueLearnerNote(user.id, paymentMessage(row, user), 'payment');
  return view(owned(row.id, user));
});
const lastDay = (endsAt) =>
  new Date(endsAt - 1).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
// "Payment received ✅ …" on WhatsApp after a verified payment.
function paymentMessage(row, user) {
  const label = planLabel(row.option);
  if (row.kind === 'topup' || row.option === 'topup')
    return 'Payment received ✅ ' + label + ': ' + row.minutes + ' minutes, usable any time until ' + lastDay(row.ends_at) + ', even after today’s daily minutes.';
  const perDay = row.minutes_per_day ? ', ' + row.minutes_per_day + ' min a day' : '';
  const time = db.prepare('SELECT daily_time FROM wa_journey WHERE learner=?').get(user.id)?.daily_time || user.call_time;
  return 'Payment received ✅ ' + label + ': ' + row.minutes + ' minutes' + perDay + ' until ' + lastDay(row.ends_at) + '. ' +
    (time ? 'I’ll ask to call you daily at ' + time + '.' : 'Tell me a time, like “daily at 8 PM”, and I’ll ask to call you daily.');
}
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
  run((req) => ({ mode: mode(), offers: offers(req.mentor, String(req.query.option || '')) })),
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
    // Price, days and minutes come from the server's quote; anything else in the body is ignored.
    const offer = offers(user, option).find((item) => item.id === option);
    if (!offer) throw failure(422, 'This option is unavailable.');
    const channel = mode();
    db.prepare(
      'INSERT INTO payments(id,user_id,option,amount,minutes,ends_at,mode,status,created_at,days,minutes_per_day,kind) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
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
      offer.days ?? null,
      offer.minutesPerDay ?? null,
      offer.kind,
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
