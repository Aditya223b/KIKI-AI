// First-touch attribution shared by the mentor QR flow and WhatsApp's "Hi Kiki · CODE".
// Partner codes are d2b; anything else is d2c with a known campaign tag or "organic".
import { db } from '../db.js';

export function sourceFor(src) {
  const code = String(src || '').trim().slice(0, 50);
  const partner = code && db.prepare('SELECT code FROM partners WHERE code=? COLLATE NOCASE').get(code);
  if (partner) return { source_channel: 'd2b', source_code: partner.code };
  return { source_channel: 'd2c', source_code: ['ig_reel', 'qr', 'referral'].includes(code) ? code : 'organic' };
}

// Records the source once; a later code never overwrites the first one.
export function recordSource(userId, src) {
  const s = sourceFor(src);
  db.prepare('UPDATE users SET source_channel=?,source_code=? WHERE id=? AND source_channel IS NULL').run(s.source_channel, s.source_code, userId);
  return db.prepare('SELECT source_channel,source_code FROM users WHERE id=?').get(userId);
}
