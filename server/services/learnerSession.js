// Who is signed in on this request: a WhatsApp login (kiki_session) or a learner-site
// session (kiki_mentor). Shared by /mentor-api and the protected /api/map.
import { createHash } from 'node:crypto';
import { db, users } from '../db.js';
import { session } from '../routes/enrollment.js';

const digest = (v) => createHash('sha256').update(v).digest('hex');
db.exec('CREATE TABLE IF NOT EXISTS mentor_sessions(digest TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires INTEGER NOT NULL)');

export function currentLearner(req) {
  const learner = session(req);
  if (learner) return users.get(learner);
  const key = /(?:^|;\s*)kiki_mentor=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  return key && db.prepare('SELECT u.* FROM users u JOIN mentor_sessions s ON s.user_id=u.id WHERE s.digest=? AND s.expires>?').get(digest(key), Date.now());
}
