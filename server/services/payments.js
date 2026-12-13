// Payments: the table, the Razorpay test-mode client, the once-per-payment ledger and refunds.
// Minutes are credited only from a verified webhook (or the demo checkout, which has no gateway),
// once per payment id, at the quote stored on the order. Prices from a browser are never read.
import { db } from '../db.js';
import { rules } from './policy.js';
import { queueNote } from './messaging.js';

db.exec(`CREATE TABLE IF NOT EXISTS payments (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), option TEXT NOT NULL,
 amount INTEGER NOT NULL, minutes INTEGER NOT NULL, ends_at INTEGER NOT NULL,
 mode TEXT NOT NULL, status TEXT NOT NULL, provider_order TEXT UNIQUE, provider_ref TEXT UNIQUE,
 created_at INTEGER NOT NULL
);
-- One row per gateway payment id: a second webhook for the same payment credits nothing.
CREATE TABLE IF NOT EXISTS payment_events (
 payment_id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES payments(id), at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS refunds (
 payment TEXT PRIMARY KEY REFERENCES payments(id), user_id TEXT NOT NULL, provider_ref TEXT,
 amount INTEGER NOT NULL, seconds_removed INTEGER NOT NULL, at INTEGER NOT NULL
)`);
{
  const cols = new Set(db.prepare('PRAGMA table_info(payments)').all().map((c) => c.name));
  if (!cols.has('days')) db.exec('ALTER TABLE payments ADD COLUMN days INTEGER');
  if (!cols.has('minutes_per_day')) db.exec('ALTER TABLE payments ADD COLUMN minutes_per_day INTEGER');
  if (!cols.has('kind')) db.exec("ALTER TABLE payments ADD COLUMN kind TEXT NOT NULL DEFAULT 'plan'");
  if (!cols.has('paid_at')) db.exec('ALTER TABLE payments ADD COLUMN paid_at INTEGER');
  if (!cols.has('refunded_at')) db.exec('ALTER TABLE payments ADD COLUMN refunded_at INTEGER');
}

export const failure = (status, message) => Object.assign(new Error(message), { status });

export function mode() {
  const key = process.env.RAZORPAY_KEY_ID,
    secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key && !secret) return 'demo';
  if (!key?.startsWith('rzp_test_') || !secret) throw failure(503, 'Checkout needs a matching pair of Razorpay test keys.');
  return 'razorpay';
}

// Razorpay's REST API, test keys only.
export async function provider(path, body) {
  if (mode() !== 'razorpay') throw failure(503, 'Test gateway unavailable.');
  try {
    const response = await fetch('https://api.razorpay.com/v1/' + path, {
      method: body ? 'POST' : 'GET',
      signal: AbortSignal.timeout(5500),
      headers: {
        Authorization: 'Basic ' + Buffer.from(process.env.RAZORPAY_KEY_ID + ':' + process.env.RAZORPAY_KEY_SECRET).toString('base64'),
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

// Records a gateway payment id once. False when it was already recorded (a repeat webhook).
export function firstEvent(paymentId, orderId, now = Date.now()) {
  return db.prepare('INSERT INTO payment_events(payment_id,order_id,at) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(paymentId, orderId, now).changes === 1;
}

// ---- Refunds (DRAFT numbers: refundDays, refundMaxUsedPercent) ----
const credit = (row) =>
  db.prepare('SELECT c.*, p.user_id FROM minute_credits c JOIN minute_plans p ON p.id=c.plan_id WHERE reference=?').get('checkout:' + row.id);

// Seconds practised on this payment's plan since it was paid, up to what the payment added.
function usedSeconds(row, granted) {
  if (!granted) return 0;
  const since = new Date(row.paid_at ?? row.created_at).toISOString();
  const used = db
    .prepare(
      `SELECT coalesce(SUM(coalesce(m.seconds_used,m.seconds_limit)),0) AS s FROM call_minutes m JOIN calls c ON c.id=m.call_id
       WHERE m.plan_id=? AND c.started_at>=?`,
    )
    .get(granted.plan_id, since).s;
  return Math.min(used, granted.seconds);
}

export function refundCheck(row, now = Date.now()) {
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status === 'refunded') return { ok: false, reason: 'already_refunded' };
  if (row.status !== 'paid') return { ok: false, reason: 'not_paid' };
  const paidAt = row.paid_at ?? row.created_at;
  const granted = credit(row);
  const used = usedSeconds(row, granted);
  const total = row.minutes * 60;
  const usedPercent = total ? Math.round((used / total) * 1000) / 10 : 0;
  const base = { usedSeconds: used, usedPercent, paidAt, refundUntil: paidAt + rules.refundMs };
  if (now - paidAt > rules.refundMs) return { ok: false, reason: 'too_late', ...base };
  if (used * 100 >= rules.refundMaxUsedPercent * total) return { ok: false, reason: 'too_much_used', ...base };
  return { ok: true, reason: 'allowed', ...base };
}

export function listPayments(now = Date.now()) {
  return db
    .prepare('SELECT p.*, u.name FROM payments p LEFT JOIN users u ON u.id=p.user_id ORDER BY p.created_at DESC LIMIT 200')
    .all()
    .map((row) => ({
      id: row.id,
      userId: row.user_id,
      name: row.name || null,
      option: row.option,
      amount: row.amount,
      minutes: row.minutes,
      mode: row.mode,
      status: row.status,
      paidAt: row.paid_at ?? (row.status === 'paid' ? row.created_at : null),
      refundedAt: row.refunded_at,
      refund: row.status === 'paid' || row.status === 'refunded' ? refundCheck(row, now) : null,
    }));
}

// Takes the minutes back that the payment added and were not used, and marks it refunded.
const settleRefund = db.transaction((row, providerRef, now) => {
  const fresh = db.prepare('SELECT * FROM payments WHERE id=?').get(row.id);
  if (fresh.status !== 'paid') throw failure(409, 'This payment is not refundable.');
  const granted = credit(fresh);
  const used = usedSeconds(fresh, granted);
  const removed = granted ? granted.seconds - used : 0;
  if (granted) {
    if (used > 0) db.prepare('UPDATE minute_credits SET seconds=? WHERE reference=?').run(used, granted.reference);
    else db.prepare('DELETE FROM minute_credits WHERE reference=?').run(granted.reference);
    // A plan that held only this payment ends now; one with other purchases keeps going.
    const left = db.prepare('SELECT count(*) AS n FROM minute_credits WHERE plan_id=? AND seconds>0').get(granted.plan_id).n;
    const others = db.prepare('SELECT count(*) AS n FROM minute_credits WHERE plan_id=? AND reference<>?').get(granted.plan_id, granted.reference).n;
    if (!left || !others) db.prepare('UPDATE minute_plans SET ends_at=min(ends_at,?) WHERE id=?').run(now, granted.plan_id);
  }
  db.prepare("UPDATE payments SET status='refunded', refunded_at=? WHERE id=?").run(now, fresh.id);
  db.prepare('INSERT INTO refunds(payment,user_id,provider_ref,amount,seconds_removed,at) VALUES(?,?,?,?,?,?)').run(
    fresh.id,
    fresh.user_id,
    providerRef,
    fresh.amount,
    removed,
    now,
  );
  const rupees = (fresh.amount / 100).toLocaleString('en-IN');
  queueNote(fresh.user_id, `Refund done ✅ ₹${rupees} is on its way back to you (usually 5–7 working days). Your remaining minutes from that plan have been removed.`, 'payment', {
    kind: 'refund',
    reason: 'refund',
    ref: fresh.id,
    now,
  });
  return { removedSeconds: removed };
});

export async function refundPayment(id, now = Date.now()) {
  const row = db.prepare('SELECT * FROM payments WHERE id=?').get(id);
  const check = refundCheck(row, now);
  if (!check.ok) throw failure(check.reason === 'not_found' ? 404 : 409, check.reason);
  let providerRef = null;
  if (row.mode === 'razorpay') {
    if (!/^pay_[a-z0-9]+$/i.test(row.provider_ref || '')) throw failure(409, 'no_gateway_payment');
    const refund = await provider('payments/' + row.provider_ref + '/refund', { amount: row.amount });
    if (!/^rfnd_[a-z0-9]+$/i.test(refund?.id || '')) throw failure(503, 'Invalid gateway refund.');
    providerRef = refund.id;
  } else providerRef = 'demo:' + row.id;
  const { removedSeconds } = settleRefund(row, providerRef, now);
  return { id, status: 'refunded', providerRef, removedSeconds, usedPercent: check.usedPercent };
}
