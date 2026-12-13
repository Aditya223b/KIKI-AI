import { keywordGoal, deadline } from '../services/goalInputs.js';
export { keywordGoal, deadline };
import express from 'express';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { db, users, messages, calls } from '../db.js';
import { demoMode } from '../services/brain.js';
import { generateJSON } from '../services/llm.js';
import { estimateTargetShare, dialFromShare, parseCallTime } from '../services/firstRun.js';
import { publicUser } from '../services/userView.js';
import { checkGuardrails, LINES } from '../services/guardrails.js';
import checkout from './checkout.js';
import call from './call.js';
import turn from './turn.js';
import tts from './tts.js';
import status from './status.js';

import { allowance } from '../services/minutesBank.js';
import { sourceFor } from '../services/source.js';
import { readCallToken } from '../services/callLink.js';
import { latestProgress, readPlan } from '../services/mentorPlan.js';
import { config } from '../config.js';
import { currentLearner } from '../services/learnerSession.js';
import { memoryView, editFact, forgetItem } from '../services/learnerMemory.js';
import { buildDashboard, SECTIONS } from '../services/dashboard.js';
import { journeySettings, saveJourneySettings, inQuietHours } from '../services/whatsappJourney.js';
import { deleteLearner, exportLearner, policies, phoneDigest } from '../services/learnerAccount.js';
import { link, linkLifetime } from '../services/callLink.js';
import { queueNote } from '../services/messaging.js';
import '../services/callScores.js';
import { synthesize, ttsEnabled } from '../services/tts.js';
import { exerciseTurn, touchCall } from '../services/mentorCall.js';
import { logSafety } from '../services/safety.js';
import { minutesLeft } from '../services/minutesBank.js';
import { rules } from '../services/policy.js';
import { setSessionCookie, clearSessionCookies } from '../services/cookies.js';

const columns={comfort_language:'TEXT',goal_category:'TEXT',goal_text:'TEXT',deadline_date:'TEXT',plan_length_days:'INTEGER',
  preferred_minutes:'INTEGER',start_dial:'INTEGER',day_answer:'TEXT',source_channel:'TEXT',source_code:'TEXT',mentor_step:'INTEGER',adult_at:'TEXT'};
db.transaction(()=>{
  const names=new Set(db.prepare('PRAGMA table_info(users)').all().map(c=>c.name));
  for(const [name,type] of Object.entries(columns)) if(!names.has(name)) db.exec('ALTER TABLE users ADD COLUMN '+name+' '+type);
  db.exec(`CREATE TABLE IF NOT EXISTS partners(code TEXT PRIMARY KEY,name TEXT NOT NULL,type TEXT NOT NULL);
    INSERT OR IGNORE INTO partners VALUES ('NIT2026','NIT demo cohort','college'),('SPEAK26','Speak practice centre','coaching');
    CREATE TABLE IF NOT EXISTS mentor_sessions(digest TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires INTEGER NOT NULL);`);
})();
const router=express.Router();
router.use(express.json({limit:'12kb'}));
router.use((req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const digest=v=>createHash('sha256').update(v).digest('hex');
const current=currentLearner;
function snapshot(user) {
  if (!user) return {step:0};
  const progress = latestProgress(user);
  return {step:user.mentor_step, user:publicUser(user), returningCaller:Boolean(progress), progress, allowance:user.mentor_step===6?allowance(user):null,
    minutesLeft:user.mentor_step===6?minutesLeft(user).minutes:null};
}
router.get('/plans/:token',async(req,res,next)=>{
  try {
    const plan=await readPlan(req.params.token);
    res.set('X-Robots-Tag','noindex, nofollow');
    const owner=current(req);
    const canPractise=Boolean(owner && db.prepare('SELECT 1 FROM plans WHERE page_token=? AND user_id=?').get(req.params.token,owner.id));
    return plan ? res.json({...plan,canPractise}) : res.sendStatus(404);
  } catch(error){ next(error); }
});
router.get('/session',(req,res)=>res.json(snapshot(current(req))));
// Public partner landing data: name and aggregate counts only, never learner details.
router.get('/partners/:code',(req,res)=>{
  const partner=db.prepare('SELECT code,name,type FROM partners WHERE code=? COLLATE NOCASE').get(String(req.params.code).slice(0,50));
  if(!partner) return res.sendStatus(404);
  const counts=db.prepare(`SELECT count(*) learners, coalesce(sum(mentor_step=6),0) onboarded,
    (SELECT count(*) FROM calls c JOIN users v ON v.id=c.user_id WHERE v.source_code=? AND c.ended_at IS NOT NULL) calls
    FROM users WHERE source_code=?`).get(partner.code,partner.code);
  res.json({...partner,...counts});
});
// A signed WhatsApp link opens this browser as that learner: the token becomes a session cookie.
router.post('/link',(req,res)=>{
  const id=readCallToken(req.body?.token);
  const learner=id && users.get(id);
  if(!learner || !learner.mentor_step) return res.status(401).json({error:'link_expired'});
  const key=randomBytes(32).toString('hex');
  db.transaction(()=>{
    db.prepare('DELETE FROM mentor_sessions WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO mentor_sessions VALUES(?,?,?)').run(digest(key),id,Date.now()+rules.sessionMs);
  })();
  setSessionCookie(res,req,'kiki_mentor',key).clearCookie('kiki_session',{path:'/'}).json(snapshot(learner));
});
router.post('/begin',(req,res)=>{
  const existing=current(req);
  if(existing) return res.json(snapshot(existing));
  if(req.body.adult!==true) return res.sendStatus(400);
  const source=sourceFor(req.body.src);
  const id=randomUUID(), key=randomBytes(32).toString('hex');
  db.transaction(()=>{
    users.create(id);
    db.prepare('UPDATE users SET mentor_step=1,adult_at=?,source_channel=?,source_code=? WHERE id=?')
      .run(new Date().toISOString(),source.source_channel,source.source_code,id);
    db.prepare('DELETE FROM mentor_sessions WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO mentor_sessions VALUES(?,?,?)').run(digest(key),id,Date.now()+rules.sessionMs);
  })();
  setSessionCookie(res,req,'kiki_mentor',key).json(snapshot(users.get(id)));
});
const langs={Hindi:/hindi|हिंदी|हिन्दी/i,English:/english|अंग्रेज़?ी|इंग्लिश/i,Tamil:/tamil|तमिल|தமிழ்/i,Telugu:/telugu|तेलुगु|తెలుగు/i,Other:/other|अन्य/i};
const categories=['job','personal','study','abroad'];
async function goalCategory(text,choice) {
  if(categories.includes(choice)) return choice;
  if(!demoMode()) try {
    const {json}=await generateJSON({system:'Classify this reason for learning English. Return only JSON {"category":"job|personal|study|abroad"}; use exactly one category.',
      schema:{type:'object',properties:{category:{type:'string',enum:categories}},required:['category']},
      messages:[{role:'user',text}],purpose:'mentor goal',maxTokens:120});
    if(categories.includes(json?.category)) return json.category;
  } catch {}
  return keywordGoal(text);
}
// One onboarding answer for learner u: shared by the web page and WhatsApp.
// Returns [status, body]; a null body means a bare status.
export async function answerStep(u,b){
  const step=u.mentor_step,text=String(b.text||'').trim().slice(0,1500);
  if(b.step!==step || step>5) return [409,snapshot(u)];
  if(checkGuardrails(text).type==='crisis') { logSafety({userId:u.id,channel:'onboarding',kind:'crisis'}); return [422,{error:LINES.crisis,crisis:true}]; }
  let fields={};
  if(step===1){
    const language=Object.keys(langs).find(k=>langs[k].test(text));
    if(!language) return [422,{field:'language'}];
    fields={comfort_language:language,mother_tongue:language,target_lang:'English'};
  } else if(step===2){
    if(!text) return [422,null];
    fields={goal_text:text,goal:text,goal_category:await goalCategory(text,b.choice)};
  } else if(step===3){
    // A spoken "no deadline" falls back to the shortest practice period the buttons offer.
    const noDeadline=/no deadline|no date|koi (?:deadline|date|tareekh|tarikh) nahi|कोई तारीख़? नहीं|समय सीमा नहीं|தேதி இல்லை|கடைசி தேதி இல்லை|గడువు లేదు|తేదీ లేదు/i.test(text);
    fields=b.noDeadline && [7,15,21,30].includes(b.days)?{deadline_date:null,plan_length_days:b.days}:deadline(text)||(noDeadline?{deadline_date:null,plan_length_days:7}:null);
    if(fields && noDeadline) fields.deadline_date=null;
    if(!fields) return [422,{field:'deadline'}];
  } else if(step===4){
    const normalized=text.replace(/[०-९]/g,c=>String('०१२३४५६७८९'.indexOf(c)));
    const duration=normalized.match(/(5|10|15|five|ten|fifteen|पाँच|पांच|दस|पंद्रह)\s*(?:minutes?|mins?|मिनट|நிமிடம்|நிமிடங்கள்|నిమిషాలు|నిమిషం)/iu);
    const slotText=duration?normalized.replace(duration[0],''):normalized;
    const time=b.time || parseCallTime(slotText).time;
    // A time with no duration ("8 baje", "evening") uses five minutes, the length of the first call.
    const mins=b.minutes || Number(duration?.[1]) || ({five:5,ten:10,fifteen:15,'पाँच':5,'पांच':5,'दस':10,'पंद्रह':15})[duration?.[1]?.toLowerCase()] || (/minutes?|mins?|मिनट|minat|நிமிட|నిమిష/i.test(normalized)?undefined:5);
    if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time||'') || ![5,10,15].includes(mins)) return [422,{field:'time'}];
    fields={call_time:time,preferred_minutes:mins};
  } else {
    if(!text && !b.skip) return [422,null];
    const dial=b.skip?20:dialFromShare(estimateTargetShare(text,'English'));
    fields={day_answer:b.skip?null:text,start_dial:dial,dial,onboarded:1,onboarding_step:'ready'};
  }
  const saved=db.transaction(()=>{
    const keys=Object.keys(fields);
    const changed=db.prepare('UPDATE users SET '+keys.map(k=>k+'=?').join(',')+',mentor_step=? WHERE id=? AND mentor_step=?')
      .run(...keys.map(k=>fields[k]),step+1,u.id,step).changes;
    if(changed && text) messages.add({userId:u.id,role:'user',text,meta:{typed:!b.voice,voice:!!b.voice,mentorStep:step}});
    return changed;
  })();
  return [saved?200:409,snapshot(users.get(u.id))];
}
// Public: the policies page, rendered from config/policies.json.
router.get('/policies',(req,res)=>{res.set('Cache-Control','public, max-age=300');res.json(policies());});
// Public: "Send me a link on WhatsApp". The answer is the same whether or not the number is
// registered; a registered learner gets a fresh signed /me link through the worker outbox.
db.exec(`CREATE TABLE IF NOT EXISTS login_link_requests(phone TEXT NOT NULL, ip TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS login_link_time ON login_link_requests(created);`);
const linkReply={ok:true,message:'If this number is registered, Kiki will send you a link on WhatsApp.'};
router.post('/login-link',(req,res)=>{
  const phone=String(req.body?.phone||'').replace(/[\s()-]/g,'');
  if(!/^\+[1-9]\d{7,14}$/.test(phone)) return res.status(400).json({error:'Enter your full WhatsApp number with country code, like +91 98765 43210.'});
  const now=Date.now(), byPhone=phoneDigest(phone), byIp=digest('ip:'+(req.ip||'local'));
  const limited=db.transaction(()=>{
    db.prepare('DELETE FROM login_link_requests WHERE created<?').run(now-3600000);
    if(db.prepare('SELECT count(*) n FROM login_link_requests WHERE phone=?').get(byPhone).n>=rules.otpPerPhonePerHour ||
       db.prepare('SELECT count(*) n FROM login_link_requests WHERE ip=?').get(byIp).n>=rules.otpPerIpPerHour) return true;
    db.prepare('INSERT INTO login_link_requests VALUES(?,?,?)').run(byPhone,byIp,now);
    const learner=db.prepare('SELECT e.learner FROM enrollments e JOIN users u ON u.id=e.learner WHERE e.phone=? AND u.mentor_step>0').get(phone)?.learner;
    if(learner) queueNote(learner,'Here is your private Kiki dashboard link. It works for '+linkLifetime()+': '+link('me'),'link',
      {kind:'login_link',reason:'learner_asked',now,ttl:rules.requestedWindowMs});
    return false;
  })();
  if(limited) return res.status(429).json({error:'Too many requests. Try again in an hour.'});
  res.status(202).json(linkReply);
});
// "Log out" on /me: ends this browser's session (either cookie) and clears both cookies.
router.post('/logout',(req,res)=>{
  const cookies=req.headers.cookie||'';
  const mentor=/(?:^|;\s*)kiki_mentor=([a-f0-9]{64})(?:;|$)/.exec(cookies)?.[1];
  const wa=/(?:^|;\s*)kiki_session=([a-f0-9]{64})(?:;|$)/.exec(cookies)?.[1];
  if(mentor) db.prepare('DELETE FROM mentor_sessions WHERE digest=?').run(digest(mentor));
  if(wa) db.prepare('DELETE FROM login_sessions WHERE digest=?').run(digest(wa));
  clearSessionCookies(res).sendStatus(204);
});
router.use((req,res,next)=>{req.mentor=current(req);return req.mentor?next():res.sendStatus(401);});
// The learner's dashboard. Each section is built on its own; see services/dashboard.js.
// ?only=plan or ?skip=plan lets the page load the slower plan separately.
router.get('/dashboard',async(req,res,next)=>{
  try {
    const list=v=>String(v||'').split(',').filter(n=>SECTIONS.includes(n));
    const only=list(req.query.only), skip=list(req.query.skip);
    res.json(await buildDashboard(req.mentor,Date.now(),(only.length?only:SECTIONS).filter(n=>!skip.includes(n))));
  } catch(e){ next(e); }
});
const LANGUAGES=['Hindi','English','Tamil','Telugu','Other'];
const clock=/^([01]\d|2[0-3]):[0-5]\d$/;
router.patch('/settings',(req,res)=>{
  const b=req.body;
  if(!b || typeof b!=='object' || Array.isArray(b)) return res.sendStatus(400);
  const bad=field=>res.status(422).json({field});
  if(b.dailyCallTime!==undefined && b.dailyCallTime!==null && !clock.test(b.dailyCallTime)) return bad('dailyCallTime');
  for(const f of ['quietStart','quietEnd']) if(b[f]!==undefined && !clock.test(b[f])) return bad(f);
  if(b.paused!==undefined && typeof b.paused!=='boolean') return bad('paused');
  if(b.comfortLanguage!==undefined && !LANGUAGES.includes(b.comfortLanguage)) return bad('comfortLanguage');
  const id=req.mentor.id;
  db.transaction(()=>{
    if(b.comfortLanguage) db.prepare('UPDATE users SET comfort_language=?,mother_tongue=? WHERE id=?').run(b.comfortLanguage,b.comfortLanguage,id);
    if(b.dailyCallTime) db.prepare('UPDATE users SET call_time=? WHERE id=?').run(b.dailyCallTime,id);
    saveJourneySettings(id,{dailyTime:b.dailyCallTime,quietStart:b.quietStart,quietEnd:b.quietEnd,paused:b.paused});
  })();
  const j=journeySettings(id), user=users.get(id);
  const time=j?.dailyTime ?? user.call_time ?? null;
  res.json({dailyCallTime:time,quietStart:j?.quietStart??null,quietEnd:j?.quietEnd??null,paused:j?j.paused:null,
    comfortLanguage:user.comfort_language||null,reminders:Boolean(j),
    insideQuietHours:Boolean(j && time && inQuietHours(time,j.quietStart,j.quietEnd))});
});
// "Delete my data": every row about this learner, in one transaction, then sign out.
router.delete('/me',(req,res)=>{
  deleteLearner(req.mentor.id);
  clearSessionCookies(res).sendStatus(204);
});
// "Download my data": profile, memory map, scores, calls (dates and minutes) and payments.
router.get('/me/export',(req,res)=>{
  res.set('Content-Disposition','attachment; filename="kiki-my-data.json"');
  res.set('Cache-Control','no-store');
  res.type('application/json').send(JSON.stringify(exportLearner(req.mentor.id,memoryView(req.mentor.id)),null,2));
});
router.use('/plans/:token/checkout',checkout);
// The signed-in learner's own memory map. Never takes a user id from the request.
router.get('/memory',(req,res)=>res.json(memoryView(req.mentor.id)));
router.get('/memory/export',(req,res)=>{
  res.set('Content-Disposition','attachment; filename="kiki-memory.json"');
  res.type('application/json').send(JSON.stringify(memoryView(req.mentor.id),null,2));
});
router.patch('/memory/fact/:id',(req,res)=>{
  const result=editFact(req.mentor.id,Number(req.params.id),req.body?.text);
  res.sendStatus(result==='ok'?204:result==='invalid'?422:404);
});
router.delete('/memory/:kind/:id',(req,res)=>res.sendStatus(forgetItem(req.mentor.id,req.params.kind,Number(req.params.id))?204:404));
router.post('/answer',async(req,res,next)=>{
  try { const [status,body]=await answerStep(req.mentor,req.body||{}); body?res.status(status).json(body):res.sendStatus(status); }
  catch(e){next(e);}
});
// Audio stays in memory. Only an active call's owner can submit a spoken turn.
const transcribing=new Set();
router.post(['/call/:id/transcribe','/stt'],express.raw({type:['audio/*','video/webm','video/mp4'],limit:'1mb'}),async(req,res)=>{
  const callId=Number(req.params.id ?? req.query.callId);
  const live=db.prepare(`SELECT 1 FROM calls c JOIN mentor_calls m ON m.call_id=c.id
    WHERE c.id=? AND c.user_id=? AND c.ended_at IS NULL AND unixepoch(c.started_at)+m.seconds>?`).get(callId,req.mentor.id,Date.now()/1000);
  if(!live) return res.sendStatus(409);
  touchCall(callId);
  if(!Buffer.isBuffer(req.body)||!req.body.length) return res.sendStatus(415);
  const key=process.env.SARVAM_API_KEY?.trim();
  if(!key || transcribing.has(callId)) return res.sendStatus(503);
  transcribing.add(callId);
  try {
    const mime=req.headers['content-type'].split(';')[0].trim().toLowerCase();
    const form=new FormData();
    form.append('file',new Blob([req.body],{type:mime}),'turn.'+mime.split('/').pop());
    form.append('model','saaras:v4');
    form.append('mode','codemix');
    const r=await fetch('https://api.sarvam.ai/speech-to-text',{method:'POST',body:form,
      headers:{'api-subscription-key':key},signal:AbortSignal.timeout(15000)});
    if(!r.ok) throw Error('HTTP '+r.status);
    const text=(await r.json()).transcript?.trim() || '';
    let reply;
    if(req.query.reply==='1' && req.mentor.mentor_step===6 && /^[a-z0-9-]{1,80}$/i.test(req.get('x-kiki-turn')||'')){
      const numeric=k=>{const raw=req.get(k);return raw && /^\d{1,7}$/.test(raw) ? Number(raw):undefined;};
      try {
        reply=await exerciseTurn(req.mentor,calls.get(callId),{text,noise:!text,requestId:req.get('x-kiki-turn'),
          exerciseVersion:numeric('x-kiki-version'),responseMs:numeric('x-kiki-response-ms'),speechMs:numeric('x-kiki-speech-ms'),
          interrupted:req.get('x-kiki-interrupted')==='1'});
      } catch {console.warn('Voice reply delayed; returning transcript for turn retry');}
    }
    if (reply?.text && !reply.action && ttsEnabled()) {
      // Start the first audible sentence while the transcript travels to the phone.
      // The playback request shares the in-flight synthesis promise.
      const first=reply.text.length>90 && reply.text.match(/^(.{8,}?[.!?।])\s+/);
      void synthesize(first ? first[1] : reply.text).catch(()=>{});
    }
    res.json({text,reply});
  } catch {
    res.status(503).json({error:'Voice transcription is temporarily unavailable.'});
  } finally {transcribing.delete(callId);}
});
router.use((req,res,next)=>{
  if(req.mentor.mentor_step!==6) return res.sendStatus(409);
  req.body={...req.body,userId:req.mentor.id};next();
});
// Server speech-to-text for phones whose browser has no speech recognition (iPhone Safari
// without dictation, some Android browsers): the call screen records each turn and sends it
// here. Only during the learner's own open call, and only when Sarvam is configured.
router.get('/stt',(req,res)=>res.sendStatus(config.sarvam.enabled?204:503));
// Heartbeat from an open call screen. A call with no turn and no heartbeat for
// callIdleCloseSeconds is closed by the server (services/callWatch.js).
router.post('/call/:id/alive',(req,res)=>{
  const open=db.prepare(`SELECT 1 FROM calls c JOIN mentor_calls m ON m.call_id=c.id WHERE c.id=? AND c.user_id=? AND c.ended_at IS NULL`)
    .get(Number(req.params.id),req.mentor.id);
  if(!open) return res.sendStatus(409);
  touchCall(Number(req.params.id));
  res.sendStatus(204);
});
router.use('/call',call);
router.use('/turn',(req,res,next)=>req.body.mode==='call'?next():res.sendStatus(400),turn);router.use('/tts',tts);router.use('/status',status);
export default router;
