import { cardPng } from '../services/journeyCard.js';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { joinJourney, welcomeAdult, intro, journeyReply, redeem, queueDue } from '../services/whatsappJourney.js';
import { finishExpired } from '../services/finishCall.js';
import { recordSource } from '../services/source.js';
import { db, users } from '../db.js';
import { rules } from '../services/policy.js';
import { setSessionCookie } from '../services/cookies.js';
import { renderLinks } from '../services/callLink.js';
import { logOutbound } from '../services/messaging.js';
import '../services/learnerAccount.js';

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
// Wrong sign-in codes per phone: policies.json's otpMaxWrong wrong codes lock that phone for otpLockMinutes.
db.exec('CREATE TABLE IF NOT EXISTS otp_locks (phone TEXT PRIMARY KEY, wrong INTEGER NOT NULL DEFAULT 0, since INTEGER NOT NULL, locked_until INTEGER)');
const lockedUntil = (phone, now) => db.prepare('SELECT locked_until FROM otp_locks WHERE phone=? AND locked_until>?').get(phone, now)?.locked_until || 0;
const lockedReply = { error: 'Too many wrong codes. Try again in ' + rules.otpLockMinutes + ' minutes.' };
// One more wrong code for this phone; returns true once the phone is locked.
const wrongCode = db.transaction((phone, now) => {
  const row = db.prepare('SELECT * FROM otp_locks WHERE phone=?').get(phone);
  const wrong = row && now - row.since < rules.otpLockMs && !(row.locked_until > 0 && row.locked_until <= now) ? row.wrong + 1 : 1;
  const locked = wrong >= rules.otpMaxWrong;
  db.prepare(`INSERT INTO otp_locks(phone,wrong,since,locked_until) VALUES(?,?,?,?) ON CONFLICT(phone) DO UPDATE SET
    wrong=excluded.wrong, since=CASE WHEN excluded.wrong=1 THEN excluded.since ELSE otp_locks.since END, locked_until=excluded.locked_until`)
    .run(phone, locked ? 0 : wrong, now, locked ? now + rules.otpLockMs : null);
  // A lock also retires every open code for that phone.
  if (locked) db.prepare('UPDATE login_attempts SET guesses=? WHERE phone=?').run(rules.otpMaxWrong, phone);
  return locked;
});
if (!db.prepare('PRAGMA table_info(login_attempts)').all().some(c=>c.name==='entry_code'))
  db.exec('ALTER TABLE login_attempts ADD COLUMN entry_code TEXT');
if (!db.prepare('PRAGMA table_info(login_attempts)').all().some(c=>c.name==='adult_at'))
  db.exec('ALTER TABLE login_attempts ADD COLUMN adult_at TEXT');
db.exec('CREATE TABLE IF NOT EXISTS whatsapp_contact (id INTEGER PRIMARY KEY CHECK(id=1), phone TEXT NOT NULL)');
function chatUrl() {
  const contact=db.prepare('SELECT phone FROM whatsapp_contact WHERE id=1').get();
  return contact ? 'https://wa.me/'+contact.phone : null;
}
const hash = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('hex');
const minute = 60000;
const ttl = rules.otpValidMs;
const hourMs = 60 * minute;
const sessionAge = rules.sessionMs;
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
  if (req.body.adult !== true) return res.status(400).json({error:'Please confirm you are at least 18 to sign up.'});
  if (!process.env.KIKI_WORKER_TOKEN) return res.status(503).json({error:'WhatsApp signup is temporarily unavailable.'});
  const now = Date.now();
  // The public listener accepts traffic from the dedicated reverse proxy. Only use
  // its forwarded address when the operator explicitly configures a trusted hop.
  const source = hash(req.ip || 'local');
  db.prepare('DELETE FROM login_attempts WHERE created<?').run(now-86400000);
  db.prepare('DELETE FROM login_sessions WHERE expires<=?').run(now);
  db.prepare('DELETE FROM outbound_notes WHERE expires<=?').run(now);
  if (lockedUntil(phone,now)) return res.status(429).json(lockedReply);
  if (db.prepare('SELECT count(*) n FROM login_attempts WHERE phone=? AND created>?').get(phone,now-hourMs).n >= rules.otpPerPhonePerHour ||
      db.prepare('SELECT count(*) n FROM login_attempts WHERE source=? AND created>?').get(source,now-hourMs).n >= rules.otpPerIpPerHour)
    return res.status(429).json({error:'Too many code requests. Try again in an hour.'});
  // The code is stored only as a hash. Every number gets the same answer, registered or not.
  const id = token(), code = String(randomInt(10 ** (rules.otpDigits - 1), 10 ** rules.otpDigits));
  db.transaction(() => {
    db.prepare('INSERT INTO login_attempts(id,phone,source,created,digest,entry_code,adult_at) VALUES(?,?,?,?,?,?,?)').run(id,phone,source,now,hash(id+code),String(req.body.src || '').slice(0,50),new Date(now).toISOString());
    enqueue.run(phone,code,'code',id,now,now+ttl);
  })();
  res.status(202).json({ challenge:id, channel:'whatsapp' });
});
enrollment.post('/verify', (req,res) => {
  const {challenge,code} = req.body;
  if (typeof challenge !== 'string' || !new RegExp('^\\d{'+rules.otpDigits+'}$').test(String(code))) return res.sendStatus(400);
  const now = Date.now();
  const attempt = db.prepare('SELECT * FROM login_attempts WHERE id=? AND created>?').get(challenge,now-ttl);
  const denied = () => res.status(401).json({error:'Check your code or request a new one.'});
  if (!attempt?.adult_at) return denied();
  if (lockedUntil(attempt.phone,now)) return res.status(429).json(lockedReply);
  if (attempt.guesses >= rules.otpMaxWrong) return denied();
  // Not delivered yet (or the number has no WhatsApp): the same answer as a wrong code.
  if (!attempt.learner) return denied();
  db.prepare('UPDATE login_attempts SET guesses=guesses+1 WHERE id=?').run(challenge);
  if (attempt.digest.length !== 64 || !timingSafeEqual(Buffer.from(hash(challenge+code)),Buffer.from(attempt.digest)))
    return wrongCode(attempt.phone,now) ? res.status(429).json(lockedReply) : denied();
  if (db.prepare("SELECT 1 FROM wa_journey WHERE stage='underage' AND learner=coalesce((SELECT learner FROM enrollments WHERE phone=?),?)").get(attempt.phone,attempt.learner))
    return res.status(403).json({error:'Kiki practice is available to adults aged 18 and over.'});
  const value = token();
  db.transaction(() => {
    db.prepare('DELETE FROM otp_locks WHERE phone=?').run(attempt.phone);
    db.prepare('UPDATE login_attempts SET guesses=? WHERE id=?').run(rules.otpMaxWrong,challenge);
    const existing = db.prepare('SELECT learner FROM enrollments WHERE phone=?').get(attempt.phone);
    const id = existing?.learner || attempt.learner;
    if (!existing) {
      db.prepare('INSERT INTO enrollments VALUES (?,?,?)').run(attempt.phone,id,now);
    }
    if (!users.get(id)) users.create(id);
    if (joinJourney(id)) recordSource(id,attempt.entry_code);
    const welcomed = welcomeAdult(id,attempt.adult_at);
    const stage=db.prepare('SELECT stage FROM wa_journey WHERE learner=?').get(id).stage;
    const greeting=welcomed || (stage==='age' ? intro : stage==='underage' ? 'Kiki practice is for adults aged 18 and over.'
      : stage==='ready' ? 'Welcome back to Kiki! Say “call” when you’re ready to practise with me.'
      : stage==='deadline' ? 'Welcome back! Is there a date you’re getting ready for? Send me a voice note, or say “no deadline”.'
      : 'Welcome back! Send me a voice note about what brought you here, or say “call me”.');
    const pending=db.prepare("SELECT 1 FROM outbound_notes WHERE phone=? AND type='voice' AND expires>?").get(attempt.phone,now);
    if (!pending) {
      enqueue.run(attempt.phone,greeting,'voice',challenge,now,now+86400000);
      logOutbound(id,'welcome','verified_signup',{now});
    }
    db.prepare('INSERT INTO login_sessions VALUES(?,?,?)').run(hash(value),id,now+sessionAge);
  })();
  setSessionCookie(res,req,'kiki_session',value).json({signedIn:true,chatUrl:chatUrl()});
});

enrollment.post('/join', (req,res)=>{
  const value=token();
  const id=db.transaction(()=>{
    const learner=redeem(req.body.key);
    if(learner) db.prepare('INSERT INTO login_sessions VALUES(?,?,?)').run(hash(value),learner,Date.now()+sessionAge);
    return learner;
  })();
  if(!id) return res.status(401).json({error:'This link has expired. Send “call” to Kiki on WhatsApp for a new one.'});
  setSessionCookie(res,req,'kiki_session',value).json({signedIn:true});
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
  res.json({line:renderLinks(line,id)});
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
    if (row.type === 'code') row.validMinutes = rules.otpValidMinutes;
    // Links are made now, at send time, so each lasts the full linkValidMinutes from here.
    else row.payload = renderLinks(row.payload, db.prepare('SELECT learner FROM enrollments WHERE phone=?').get(row.phone)?.learner, now);
    return row;
  })();
  if(['recap','offer'].includes(job?.type) && job.challenge){
    const card=db.prepare('SELECT snapshot FROM journey_cards WHERE call_id=?').get(job.challenge);
    try { if(card) job.image=cardPng(JSON.parse(card.snapshot)).toString('base64'); }
    catch { console.warn('Journey image unavailable; delivering recap text'); }
  }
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
    const reply = JSON.parse(row.payload);
    if (reply.text) reply.text = renderLinks(reply.text, row.learner, now);
    return {id:row.id, lease:row.lease, learner:row.learner, reply};
  })();
  res.json({job});
});
workerJobs.post('/outbox/delivered', (req,res) => {
  const {id,lease} = req.body || {};
  const gone = db.prepare('DELETE FROM wa_outbox WHERE id=? AND lease=?').run(id,lease).changes;
  res.sendStatus(gone ? 204 : 409);
});

// "Delete my data", the worker's half: it claims a deleted learner's id, wipes its own
// learner_chat, peer_alias and handled rows for it, then confirms, and the id is gone here too.
workerJobs.post('/forget/claim', (_req,res) => {
  const now = Date.now();
  const job = db.transaction(() => {
    const row = db.prepare('SELECT id,learner FROM wa_forget WHERE available<=? ORDER BY id LIMIT 1').get(now);
    if (!row) return null;
    row.lease = token();
    db.prepare('UPDATE wa_forget SET available=?, lease=? WHERE id=?').run(now+90000,row.lease,row.id);
    return row;
  })();
  res.json({job});
});
workerJobs.post('/forget/done', (req,res) => {
  const {id,lease} = req.body || {};
  const gone = db.prepare('DELETE FROM wa_forget WHERE id=? AND lease=?').run(id,lease).changes;
  res.sendStatus(gone ? 204 : 409);
});
