// Signed, short-lived links that open the browser call (or plan/checkout) for one
// WhatsApp learner without a login. The token names the learner and an expiry and is
// signed with a server secret; the page exchanges it for the usual mentor session cookie.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { db } from '../db.js';
import { rules } from './policy.js';

db.exec('CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
db.prepare("INSERT OR IGNORE INTO app_secrets VALUES ('call_link', ?)").run(randomBytes(32).toString('hex'));

export const LINK_TTL_MS = rules.linkValidMs;

function secret() {
  return process.env.KIKI_LINK_SECRET || db.prepare("SELECT value FROM app_secrets WHERE name='call_link'").get().value;
}
const sign = (body) => createHmac('sha256', secret()).update('kiki-call-link:' + body).digest('base64url');

export function makeCallToken(userId, now = Date.now()) {
  const body = Buffer.from(String(userId)).toString('base64url') + '.' + (now + LINK_TTL_MS).toString(36);
  return body + '.' + sign(body);
}

// The learner id the token was issued for, or null if it is forged, altered or expired.
export function readCallToken(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 300) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every(Boolean)) return null;
  const [user, expiry, signature] = parts;
  const expected = Buffer.from(sign(user + '.' + expiry));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (!(parseInt(expiry, 36) > now)) return null;
  return Buffer.from(user, 'base64url').toString();
}

export function publicOrigin() {
  return (process.env.KIKI_PUBLIC_ORIGIN || 'http://localhost:' + (process.env.PORT || 3000)).replace(/\/+$/, '');
}

// Links Kiki sends on WhatsApp. Each carries a fresh signed token.
export const callLink = (userId) => publicOrigin() + '/call?wa=' + makeCallToken(userId);
export const planLink = (userId, planUrl) => publicOrigin() + planUrl + '?wa=' + makeCallToken(userId);
export const payLink = (userId, planUrl) => publicOrigin() + planUrl + '/pay?wa=' + makeCallToken(userId);
// The private dashboard (/me), opened already signed in.
export const dashboardLink = (userId, hash = '') => publicOrigin() + '/me?wa=' + makeCallToken(userId) + hash;

// ---- Links made at send time ----
// A queued WhatsApp message (outbound_notes, wa_outbox) can wait before the worker sends it, so
// it carries placeholders and gets fresh links when the worker claims it: each link is valid for
// policies.json's linkValidMinutes from that moment, scheduled sends included.
//   {{link:me}} {{link:me#plans}}   the dashboard, signed in
//   {{link:call}}                   a one-time /call#join= link (stored hashed in wa_links)
//   {{link:wacall}}                 a signed /call?wa= link
//   {{link:plan:/u/x}} {{link:pay:/u/x}}
db.exec('CREATE TABLE IF NOT EXISTS wa_links (digest TEXT PRIMARY KEY, learner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL)');
export const link = (kind, arg = '') => '{{link:' + kind + (arg ? (arg.startsWith('#') ? arg : ':' + arg) : '') + '}}';
const PLACEHOLDER = /\{\{link:([a-z]+)(?::([^}#\s]+))?(#[a-z]+)?\}\}/g;

export function joinLink(userId, now = Date.now()) {
  const key = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM wa_links WHERE expires<=?').run(now);
  db.prepare('INSERT INTO wa_links VALUES(?,?,?)').run(createHash('sha256').update(key).digest('hex'), userId, now + LINK_TTL_MS);
  return publicOrigin() + '/call#join=' + key;
}

export function renderLinks(text, userId, now = Date.now()) {
  if (typeof text !== 'string' || !text.includes('{{link:')) return text;
  return text.replace(PLACEHOLDER, (whole, kind, arg = '', hash = '') => {
    if (!userId) return '';
    const token = makeCallToken(userId, now);
    if (kind === 'me') return publicOrigin() + '/me?wa=' + token + hash;
    if (kind === 'call') return joinLink(userId, now);
    if (kind === 'wacall') return publicOrigin() + '/call?wa=' + token;
    if (kind === 'plan' && arg.startsWith('/u/')) return publicOrigin() + arg + '?wa=' + token;
    if (kind === 'pay' && arg.startsWith('/u/')) return publicOrigin() + arg + '/pay?wa=' + token;
    return '';
  });
}
// "one hour", "30 minutes": how long a link lasts, for message copy.
export function linkLifetime() {
  const m = rules.linkValidMinutes;
  return m % 60 ? m + ' minutes' : m === 60 ? 'one hour' : m / 60 + ' hours';
}
