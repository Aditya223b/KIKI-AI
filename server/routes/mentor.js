import express from 'express';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { db, users, messages } from '../db.js';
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
function current(req) {
  const key=/(?:^|;\s*)kiki_mentor=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1];
  return key && db.prepare('SELECT u.* FROM users u JOIN mentor_sessions s ON s.user_id=u.id WHERE s.digest=? AND s.expires>?').get(digest(key),Date.now());
}
function snapshot(user) {
  if (!user) return {step:0};
  const progress = latestProgress(user);
  return {step:user.mentor_step, user:publicUser(user), returningCaller:Boolean(progress), progress, allowance:user.mentor_step===6?allowance(user):null};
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
  const key=randomBytes(32).toString('hex'), age=30*86400000;
  db.transaction(()=>{
    db.prepare('DELETE FROM mentor_sessions WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO mentor_sessions VALUES(?,?,?)').run(digest(key),id,Date.now()+age);
  })();
  res.cookie('kiki_mentor',key,{httpOnly:true,secure:req.secure,sameSite:'lax',maxAge:age,path:'/'}).json(snapshot(learner));
});
router.post('/begin',(req,res)=>{
  const existing=current(req);
  if(existing) return res.json(snapshot(existing));
  if(req.body.adult!==true) return res.sendStatus(400);
  const source=sourceFor(req.body.src);
  const id=randomUUID(), key=randomBytes(32).toString('hex'), age=30*86400000;
  db.transaction(()=>{
    users.create(id);
    db.prepare('UPDATE users SET mentor_step=1,adult_at=?,source_channel=?,source_code=? WHERE id=?')
      .run(new Date().toISOString(),source.source_channel,source.source_code,id);
    db.prepare('DELETE FROM mentor_sessions WHERE expires<=?').run(Date.now());
    db.prepare('INSERT INTO mentor_sessions VALUES(?,?,?)').run(digest(key),id,Date.now()+age);
  })();
  res.cookie('kiki_mentor',key,{httpOnly:true,secure:req.secure,sameSite:'lax',maxAge:age,path:'/'}).json(snapshot(users.get(id)));
});
const langs={Hindi:/hindi|हिंदी|हिन्दी/i,English:/english|अंग्रेज़?ी|इंग्लिश/i,Tamil:/tamil|तमिल|தமிழ்/i,Telugu:/telugu|तेलुगु|తెలుగు/i,Other:/other|अन्य/i};
export function keywordGoal(s) {
  if (/interview|job|naukri|साक्षात्कार|इंटरव्यू|नौकरी|வேலை|நேர்காணல்|ఉద్యోగం|ఉద్యోగ|ఇంటర్వ్యూ/i.test(s)) return 'job';
  if (/ielts|college|exam|studies|पढ़ाई|परीक्षा|कॉलेज|படிப்பு|தேர்வு|கல்லூரி|చదువు|పరీక్ష|కాలేజీ/i.test(s)) return 'study';
  if (/abroad|visa|canada|\buk\b|gulf|विदेश|वी[जज़]+ा|कनाडा|வெளிநாடு|విదేశ/i.test(s)) return 'abroad';
  return 'personal';
}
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
function today(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
export function deadline(text,base=today()) {
  let s=text.toLowerCase().replace(/[०-९]/g,c=>String('०१२३४५६७८९'.indexOf(c)));
  const numberWords={one:1,two:2,three:3,five:5,seven:7,ten:10,fifteen:15,twenty:20,thirty:30,'एक':1,'दो':2,'तीन':3,'सात':7,'दस':10,'पंद्रह':15,'तीस':30};
  for(const [word,n] of Object.entries(numberWords)) s=s.replace(new RegExp('(?:^|\\s)'+word+'(?=\\s)','gu'),' '+n);
  const period=s.match(/(\d+)\s*(weeks?|months?|हफ्ते|हफ़्ते|सप्ताह|महीन[ेा]|வாரம்|வாரங்கள்|மாதம்|மாதங்கள்|వారం|వారాలు|నెల|నెలలు)/u);
  if(period) s=s.replace(period[0],Number(period[1])*(/month|महीन|மாத|నెల/.test(period[2])?30:7)+' days');
  let days=/tomorrow|कल|\bkal\b|நாளை|రేపు/.test(s)?1:/next week|अगले हफ्ते|अगले हफ़्ते|अगले सप्ताह/.test(s)?7:Number(s.match(/(\d{1,3})\s*(?:days?|दिन|நாட்கள்|நாள்|రోజులు|రోజు)/u)?.[1]);
  const iso=s.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  if(iso){const d=Date.parse(iso);if(!Number.isFinite(d)||new Date(d).toISOString().slice(0,10)!==iso)return null;days=(d-Date.parse(base))/86400000;}
  if (!Number.isInteger(days)||days<0||days>730) return null;
  return {deadline_date:new Date(Date.parse(base)+days*86400000).toISOString().slice(0,10),plan_length_days:Math.max(1,days)};
}
// One onboarding answer for learner u: shared by the web page and WhatsApp.
// Returns [status, body]; a null body means a bare status.
export async function answerStep(u,b){
  const step=u.mentor_step,text=String(b.text||'').trim().slice(0,1500);
  if(b.step!==step || step>5) return [409,snapshot(u)];
  if(checkGuardrails(text).type==='crisis') return [422,{error:LINES.crisis,crisis:true}];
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
router.use((req,res,next)=>{req.mentor=current(req);return req.mentor?next():res.sendStatus(401);});
router.use('/plans/:token/checkout',checkout);
router.post('/answer',async(req,res,next)=>{
  try { const [status,body]=await answerStep(req.mentor,req.body||{}); body?res.status(status).json(body):res.sendStatus(status); }
  catch(e){next(e);}
});
router.use((req,res,next)=>{
  if(req.mentor.mentor_step!==6) return res.sendStatus(409);
  req.body={...req.body,userId:req.mentor.id};next();
});
// Server speech-to-text for phones whose browser has no speech recognition (iPhone Safari
// without dictation, some Android browsers): the call screen records each turn and sends it
// here. Only during the learner's own open call, and only when Sarvam is configured.
router.get('/stt',(req,res)=>res.sendStatus(config.sarvam.enabled?204:503));
router.post('/stt',express.raw({type:['audio/*','video/webm','video/mp4','application/octet-stream'],limit:'3mb'}),async(req,res,next)=>{
  try {
    if(!config.sarvam.enabled) return res.sendStatus(503);
    const open=db.prepare('SELECT 1 FROM calls WHERE id=? AND user_id=? AND ended_at IS NULL').get(String(req.query.callId||''),req.mentor.id);
    if(!open) return res.sendStatus(409);
    if(!Buffer.isBuffer(req.body)||req.body.length<200) return res.json({text:''});
    const type=String(req.headers['content-type']||'audio/webm').split(';')[0];
    const form=new FormData();
    form.append('file',new Blob([req.body],{type}),'turn.'+(type.includes('mp4')||type.includes('m4a')?'m4a':type.includes('ogg')?'ogg':type.includes('wav')?'wav':'webm'));
    form.append('model','saaras:v4');
    form.append('mode','codemix');
    const r=await fetch('https://api.sarvam.ai/speech-to-text',{method:'POST',body:form,headers:{'api-subscription-key':config.sarvam.apiKey},signal:AbortSignal.timeout(30000)});
    if(!r.ok){ console.warn('Sarvam speech-to-text HTTP',r.status); return res.sendStatus(502); }
    res.json({text:String((await r.json()).transcript||'').trim().slice(0,1500)});
  } catch(e){ next(e); }
});
router.use('/call',call);
router.use('/turn',(req,res,next)=>req.body.mode==='call'?next():res.sendStatus(400),turn);router.use('/tts',tts);router.use('/status',status);
export default router;
