import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { db, users, messages } from '../db.js';
import { createWithGreeting } from './user.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS login_attempts (
    id TEXT PRIMARY KEY, phone TEXT NOT NULL, source TEXT NOT NULL, created INTEGER NOT NULL,
    digest TEXT NOT NULL, guesses INTEGER DEFAULT 0, learner TEXT
  );
  CREATE INDEX IF NOT EXISTS login_time ON login_attempts(created);
  CREATE TABLE IF NOT EXISTS enrollments (phone TEXT PRIMARY KEY, learner TEXT NOT NULL, consent_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS login_sessions (digest TEXT PRIMARY KEY, learner TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS wa_outbox (
    id INTEGER PRIMARY KEY, learner TEXT NOT NULL, payload TEXT NOT NULL,
    available INTEGER NOT NULL, expires INTEGER NOT NULL, lease TEXT
  );
  CREATE TABLE IF NOT EXISTS outbound_notes (
    id INTEGER PRIMARY KEY, phone TEXT NOT NULL, payload TEXT NOT NULL, type TEXT NOT NULL,
    challenge TEXT, available INTEGER NOT NULL, expires INTEGER NOT NULL, lease TEXT
  );
`);
const hash = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('hex');
const minute = 60000;
const ttl = 10 * minute;
const sessionAge = 30 * 86400000;
const enqueue = db.prepare('INSERT INTO outbound_notes(phone,payload,type,challenge,available,expires) VALUES (?,?,?,?,?,?)');
const cookie = req => /(?:^|;\s*)kiki_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
export function session(req) {
  const value = cookie(req);
  return value && db.prepare('SELECT learner FROM login_sessions WHERE digest=? AND expires>?').get(hash(value), Date.now())?.learner;
}

export const enrollment = Router();
enrollment.use((_req,res,next) => { res.set('Cache-Control','no-store'); next(); });
enrollment.get('/session', (req,res) => res.json({ signedIn: Boolean(session(req)), channel:'whatsapp' }));
enrollment.post('/logout', (req,res) => {
  db.prepare('DELETE FROM login_sessions WHERE digest=?').run(hash(cookie(req) || ''));
  res.clearCookie('kiki_session', { path: '/' }).sendStatus(204);
});
enrollment.post('/start', (req,res) => {
  const phone = String(req.body.phone || '').replace(/[\s()-]/g,'');
  if (!/^\+[1-9]\d{7,14}$/.test(phone) || req.body.consent !== true) return res.status(400).json({error:'Enter your full number with country code and agree to receive messages.'});
  if (!process.env.KIKI_WORKER_TOKEN) return res.status(503).json({error:'WhatsApp signup is temporarily unavailable.'});
  const now = Date.now();
  // The public listener accepts traffic from the dedicated reverse proxy. Only use
  // its forwarded address when the operator explicitly configures a trusted hop.
  const source = hash(req.ip || 'local');
  db.prepare('DELETE FROM login_attempts WHERE created<?').run(now-86400000);
  db.prepare('DELETE FROM login_sessions WHERE expires<=?').run(now);
  db.prepare('DELETE FROM outbound_notes WHERE expires<=?').run(now);
  if (db.prepare('SELECT count(*) n FROM login_attempts WHERE phone=? AND created>?').get(phone,now-3600000).n >= 3 ||
      db.prepare('SELECT count(*) n FROM login_attempts WHERE source=? AND created>?').get(source,now-3600000).n >= 20)
    return res.status(429).json({error:'Too many code requests. Try again in an hour.'});
  const id = token(), code = String(randomInt(100000,1000000));
  db.transaction(() => {
    db.prepare('INSERT INTO login_attempts(id,phone,source,created,digest) VALUES(?,?,?,?,?)').run(id,phone,source,now,hash(id+code));
    enqueue.run(phone,code,'code',id,now,now+ttl);
  })();
  res.status(202).json({ challenge:id, channel:'whatsapp' });
});
enrollment.post('/verify', (req,res) => {
  const {challenge,code} = req.body;
  if (typeof challenge !== 'string' || !/^\d{6}$/.test(String(code))) return res.sendStatus(400);
  const now = Date.now();
  const attempt = db.prepare('SELECT * FROM login_attempts WHERE id=? AND created>? AND guesses<5').get(challenge,now-ttl);
  const denied = () => res.status(401).json({error:'Check your code or request a new one.'});
  if (!attempt) return denied();
  if (!attempt.learner) return res.status(409).json({error:'Connecting your WhatsApp profile. Please try again in a moment.'});
  db.prepare('UPDATE login_attempts SET guesses=guesses+1 WHERE id=?').run(challenge);
  if (attempt.digest.length !== 64 || !timingSafeEqual(Buffer.from(hash(challenge+code)),Buffer.from(attempt.digest))) return denied();
  const value = token();
  db.transaction(() => {
    db.prepare('UPDATE login_attempts SET guesses=5 WHERE id=?').run(challenge);
    const existing = db.prepare('SELECT learner FROM enrollments WHERE phone=?').get(attempt.phone);
    const id = existing?.learner || attempt.learner;
    if (!existing) {
      db.prepare('INSERT INTO enrollments VALUES (?,?,?)').run(attempt.phone,id,now);
      const user = users.get(id) || createWithGreeting(id);
      if (!user.onboarded) {
        const history = messages.listChat(id);
        const notes = history.some(m => m.role === 'user') ? history.filter(m=>m.role==='kiki').slice(-1) : history.filter(m=>m.role==='kiki');
        for (const note of notes) enqueue.run(attempt.phone,note.text,'voice',null,now,now+86400000);
      }
    }
    db.prepare('INSERT INTO login_sessions VALUES(?,?,?)').run(hash(value),id,now+sessionAge);
  })();
  res.cookie('kiki_session',value,{httpOnly:true,sameSite:'lax',secure:req.secure,maxAge:sessionAge,path:'/'}).json({signedIn:true});
});

export const workerJobs = Router();
workerJobs.use((req,res,next) => {
  const key = process.env.KIKI_WORKER_TOKEN;
  if (!key || !timingSafeEqual(Buffer.from(hash(req.headers.authorization || '')),Buffer.from(hash('Bearer '+key)))) return res.sendStatus(403);
  next();
});
workerJobs.post('/claim', (_req,res) => {
  const now = Date.now();
  const job = db.transaction(() => {
    const row = db.prepare('SELECT * FROM outbound_notes o WHERE available<=? AND expires>? AND NOT EXISTS (SELECT 1 FROM outbound_notes prior WHERE prior.phone=o.phone AND prior.id<o.id AND prior.expires>?) ORDER BY id LIMIT 1').get(now,now,now);
    if (!row) return null;
    row.lease = token();
    db.prepare('UPDATE outbound_notes SET available=?, lease=? WHERE id=?').run(now+90000,row.lease,row.id);
    return row;
  })();
  res.json({job});
});
workerJobs.post('/delivered', (req,res) => {
  const {id,lease,learner} = req.body;
  const row = db.prepare('SELECT * FROM outbound_notes WHERE id=? AND lease=?').get(id,lease);
  if (!row) return res.sendStatus(409);
  db.transaction(() => {
    if (row.type==='code') db.prepare('UPDATE login_attempts SET learner=? WHERE id=?').run(learner,row.challenge);
    db.prepare('DELETE FROM outbound_notes WHERE id=?').run(id);
  })();
  res.json({ok:true});
});

// The WhatsApp follow-up outbox (services/whatsappNotify.js): one message per claim,
// in order per learner, leased for 90 s so a crashed worker's message is retried.
workerJobs.post('/outbox/claim', (_req,res) => {
  const now = Date.now();
  const job = db.transaction(() => {
    db.prepare('DELETE FROM wa_outbox WHERE expires<=?').run(now);
    const row = db.prepare('SELECT * FROM wa_outbox o WHERE available<=? AND NOT EXISTS (SELECT 1 FROM wa_outbox prior WHERE prior.learner=o.learner AND prior.id<o.id) ORDER BY id LIMIT 1').get(now);
    if (!row) return null;
    row.lease = token();
    db.prepare('UPDATE wa_outbox SET available=?, lease=? WHERE id=?').run(now+90000,row.lease,row.id);
    return {id:row.id, lease:row.lease, learner:row.learner, reply:JSON.parse(row.payload)};
  })();
  res.json({job});
});
workerJobs.post('/outbox/delivered', (req,res) => {
  const {id,lease} = req.body || {};
  const gone = db.prepare('DELETE FROM wa_outbox WHERE id=? AND lease=?').run(id,lease).changes;
  res.sendStatus(gone ? 204 : 409);
});
