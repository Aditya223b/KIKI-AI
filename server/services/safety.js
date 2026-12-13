// Safety events (a crisis signal on WhatsApp or in a call): when, where and what kind, never the
// words. Transcript text is not stored here, and a crisis turn's own text is not stored at all.
import { db } from '../db.js';

db.exec(`CREATE TABLE IF NOT EXISTS safety_events (
  id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, call_id INTEGER, channel TEXT NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL)`);

export function logSafety({ userId, callId = null, channel, kind }) {
  if (!userId) return;
  db.prepare('INSERT INTO safety_events(user_id,call_id,channel,kind,at) VALUES(?,?,?,?,?)').run(userId, callId, channel, kind, new Date().toISOString());
}
