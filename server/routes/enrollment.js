import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { joinJourney, intro, journeyReply, redeem, queueDue } from '../services/whatsappJourney.js';
import { finishExpired } from '../services/finishCall.js';
import { recordSource } from '../services/source.js';
import { db, users } from '../db.js';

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
if (!db.prepare('PRAGMA table_info(login_attempts)').all().some(c=>c.name==='entry_code'))
  db.exec('ALTER TABLE login_attempts ADD COLUMN entry_code TEXT');
db.exec('CREATE TABLE IF NOT EXISTS whatsapp_contact (id INTEGER PRIMARY KEY CHECK(id=1), phone TEXT NOT NULL)');
function chatUrl() {
  const contact=db.prepare('SELECT phone FROM whatsapp_contact WHERE id=1').get();
  return contact ? 'https://wa.me/'+contact.phone : null;
}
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
enrollment.get('/session', (req,res) => res.json({ signedIn: Boolean(session(req)), channel:'whatsapp', chatUrl:chatUrl() }));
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
    db.prepare('INSERT INTO login_attempts(id,phone,source,created,digest,entry_code) VALUES(?,?,?,?,?,?)').run(id,phone,source,now,hash(id+code),String(req.body.src || '').slice(0,50));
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
    }
    if (!users.get(id)) users.create(id);
    if (joinJourney(id)) recordSource(id,attempt.entry_code);
    const stage=db.prepare('SELECT stage FROM wa_journey WHERE learner=?').get(id).stage;
    const greeting=stage==='age' ? intro : stage==='underage' ? 'Kiki practice is for adults aged 18 and over.'
      : stage==='ready' ? 'Welcome back! Say “call” when you’re ready to practise with me.'
      : stage==='deadline' ? 'Welcome back! Is there a date you’re getting ready for? Send me a voice note, or say “no deadline”.'
      : 'Welcome back! Send me a voice note about why you want to feel more confident speaking English.';
    const pending=db.prepare("SELECT 1 FROM outbound_notes WHERE phone=? AND type='voice' AND expires>?").get(attempt.phone,now);
    if (!pending) enqueue.run(attempt.phone,greeting,'voice',challenge,now,now+86400000);
    db.prepare('INSERT INTO login_sessions VALUES(?,?,?)').run(hash(value),id,now+sessionAge);
  })();
  res.cookie('kiki_session',value,{httpOnly:true,sameSite:'lax',secure:req.secure,maxAge:sessionAge,path:'/'}).json({signedIn:true,chatUrl:chatUrl()});
});

enrollment.post('/join', (req,res)=>{
  const value=token();
  const id=db.transaction(()=>{
    const learner=redeem(req.body.key);
    if(learner) db.prepare('INSERT INTO login_sessions VALUES(?,?,?)').run(hash(value),learner,Date.now()+sessionAge);
    return learner;
  })();
  if(!id) return res.status(401).json({error:'This link expired or was already opened. Ask Kiki for a new call link.'});
  res.cookie('kiki_session',value,{httpOnly:true,sameSite:'lax',secure:req.secure,maxAge:sessionAge,path:'/'}).json({signedIn:true});
});

export const workerJobs = Router();
workerJobs.use((req,res,next) => {
  const key = process.env.KIKI_WORKER_TOKEN;
  if (!key || !timingSafeEqual(Buffer.from(hash(req.headers.authorization || '')),Buffer.from(hash('Bearer '+key)))) return res.sendStatus(403);
  next();
});
workerJobs.post('/reply',(req,res)=>{
  const {id,text,voice}=req.body;
  let line=journeyReply(id,text,voice===true);
  if(line===null && db.prepare('SELECT 1 FROM enrollments WHERE learner=?').get(id)) {
    joinJourney(id); line=intro;
  }
  if(line===null) {
    const entry=String(text||'').match(/^hi kiki\s*[·:,-]?\s+([a-z0-9_-]{2,50})[.!]?$/i);
    const link=new URL('/',process.env.KIKI_PUBLIC_ORIGIN || 'http://localhost:3000');
    if(entry) link.searchParams.set('code',entry[1]);
    line='Hi, I’m Kiki. Verify your WhatsApp number to start English practice: '+link.href;
  }
  res.json({line});
});
workerJobs.post('/claim', (req,res) => {
  const sender=req.body?.sender;
  if(typeof sender==='string' && /^[1-9]\d{7,14}$/.test(sender))
    db.prepare('INSERT INTO whatsapp_contact VALUES (1,?) ON CONFLICT(id) DO UPDATE SET phone=excluded.phone WHERE phone<>excluded.phone').run(sender);
  const now = Date.now();
  const job = db.transaction(() => {
    const expired=db.prepare(`SELECT DISTINCT c.user_id FROM calls c JOIN mentor_calls m ON m.call_id=c.id
      JOIN wa_journey j ON j.learner=c.user_id WHERE c.ended_at IS NULL
      AND unixepoch(c.started_at)+m.seconds<=? LIMIT 10`).all(Math.floor(now/1000));
    for (const call of expired) finishExpired(users.get(call.user_id));
    queueDue(now);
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
