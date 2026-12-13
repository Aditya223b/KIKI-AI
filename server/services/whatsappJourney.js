import { createHash, randomBytes } from 'node:crypto';
import { db, users, messages } from '../db.js';
import { deadline, keywordGoal } from './goalInputs.js';
import { parseCallTime } from './firstRun.js';
import { checkGuardrails, LINES } from './guardrails.js';
import { allowance } from './minutesBank.js';

db.exec(`CREATE TABLE IF NOT EXISTS wa_journey (
  learner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, stage TEXT NOT NULL,
  next_at INTEGER, daily_time TEXT, last_prompt TEXT, is_requested INTEGER DEFAULT 0);
  CREATE INDEX IF NOT EXISTS wa_due ON wa_journey(next_at);
  CREATE TABLE IF NOT EXISTS wa_links (digest TEXT PRIMARY KEY, learner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);`);
export const intro = 'Hi, I’m Kiki, your AI English speaking partner. Are you 18 or older? Send me a short voice note to say yes or no.';
const goalPrompt = 'Tell me in a voice note: why would you like to feel more confident speaking English? You can speak English, Hindi, or whichever language feels easiest.';
const offer = 'Shall we practise that together on a friendly five-minute browser call? Say “call me now”, or tell me a time.';
const origin = () => process.env.KIKI_PUBLIC_ORIGIN || 'http://localhost:3000';
const hour = 3600000;
const day = 24 * hour;
const indiaOffset = 5.5 * hour;
const hash = value => createHash('sha256').update(value).digest('hex');
const indiaDate = now => new Date(now + indiaOffset).toISOString().slice(0,10);
export function joinJourney(id) {
  return db.prepare("INSERT OR IGNORE INTO wa_journey(learner,stage) VALUES(?,'age')").run(id).changes;
}
function update(id, stage) {
  db.prepare('UPDATE wa_journey SET stage=? WHERE learner=?').run(stage,id);
}
function invitation(id, now) {
  const bank = allowance(users.get(id), now);
  if (bank.reason) {
    const plan = db.prepare('SELECT page_token FROM plans WHERE user_id=?').get(id);
    return 'Your practice allowance is used up for now.' + (plan ? ' View your plan: '+origin()+'/u/'+plan.page_token : '');
  }
  const key = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM wa_links WHERE expires<=?').run(now);
  db.prepare('INSERT INTO wa_links VALUES(?,?,?)').run(hash(key),id,now+hour);
  return 'Tap to join Kiki in your browser. This private link lasts one hour. '+origin()+'/call#join='+key;
}
export function redeem(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return null;
  return db.prepare('DELETE FROM wa_links WHERE digest=? AND expires>? RETURNING learner').get(hash(key),Date.now())?.learner;
}
function targetDate(text, now) {
  if (/कोई तारीख तय नहीं|कोई समय सीमा नहीं|कोई डेडलाइन नहीं|no (?:fixed |specific )?(?:deadline|date)|no rush|कोई तारीख नहीं|koi (?:date|deadline) nahi/i.test(text)) return {deadline_date:null,plan_length_days:7};
  const base=indiaDate(now);
  const parsed=deadline(text,base);
  if(parsed) return parsed;
  const days=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
  const hindiDays=['रविवार','सोमवार','मंगलवार','बुधवार','गुरुवार','शुक्रवार','शनिवार'];
  const weekday=days.findIndex((d,i)=>text.includes(hindiDays[i]) || new RegExp('\\b'+d+'\\b','i').test(text));
  if(weekday<0) return null;
  const offset=(weekday-new Date(base).getUTCDay()+7)%7 || 7;
  return deadline(offset+' days',base);
}
function startPractice(id, when) {
  db.prepare(`UPDATE users SET deadline_date=?,plan_length_days=?,target_lang='English',
    preferred_minutes=5,mentor_step=6,onboarding_step='ready',onboarded=1,start_dial=coalesce(start_dial,dial)
    WHERE id=?`).run(when.deadline_date,when.plan_length_days,id);
  update(id,'ready');
  const lang=users.get(id).comfort_language;
  if(lang==='Hindi') return 'क्या हम पाँच मिनट इसकी प्रैक्टिस करें? अभी शुरू करने के लिए “कॉल करो” कहिए, या अपना समय बताइए।';
  return offer;
}
function nextTime(time, now, tomorrow=false) {
  const at=Date.parse(indiaDate(now)+'T'+time+':00+05:30');
  return tomorrow || at<=now ? at+day : at;
}
function respond(j,text,now) {
  const id=j.learner;
  const risk=checkGuardrails(text);
  if(risk.type==='crisis') return LINES.crisis;
  if(risk.type==='blocked') return LINES.blockedLast;
  if (/^(?:stop|pause|unsubscribe)\b/i.test(text)) {
    db.prepare('UPDATE wa_journey SET daily_time=NULL,next_at=NULL,is_requested=0 WHERE learner=?').run(id);
    db.prepare("DELETE FROM outbound_notes WHERE type='prompt' AND phone IN (SELECT phone FROM enrollments WHERE learner=?)").run(id);
    return 'Reminders are paused. You can message me when you want to practise.';
  }
  if(j.stage==='underage') return 'Kiki practice is available to adults aged 18 and over.';
  if(j.stage==='age') {
    const statedAge=text.match(/(?:i(?:’m|'m| am)|aged?)\s+(\d{1,2})\b|\b(\d{1,2}) years? old/i);
    const age=statedAge?Number(statedAge[1]||statedAge[2]):null;
    if ((age!==null && age<18) || /\b(?:no|under|minor|not)\b|नहीं/i.test(text)) {
      update(id,'underage'); return 'Kiki practice is available to adults aged 18 and over.';
    }
    if(!(age>=18) && !/^(yes|yeah|yep|haan|हाँ|हां)\b/i.test(text) && !/^(हाँ|हां)|(?:i am|i’m|i'm) (?:an adult|18 or older)|^18\+$/i.test(text)) return intro;
    db.prepare('UPDATE users SET adult_at=? WHERE id=?').run(new Date(now).toISOString(),id);
    update(id,'goal');return goalPrompt;
  }
  if(j.stage==='goal') {
    if(text.length<4 || /^(hi|hello|thanks|can you hear me|am i audible|hi,? i.?m audible|yes|okay)[?!. ]*$/i.test(text)) return 'I can hear you. '+goalPrompt;
    const lang=/[\u0900-\u097f]|\b(?:mujhe|mera|meri|naukri)\b/i.test(text)?'Hindi':/[\u0b80-\u0bff]/.test(text)?'Tamil':/[\u0c00-\u0c7f]/.test(text)?'Telugu':'English';
    db.prepare('UPDATE users SET goal=?,goal_text=?,goal_category=?,comfort_language=?,mother_tongue=? WHERE id=?').run(text,text,keywordGoal(text),lang,lang,id);
    const date=targetDate(text,now);
    if(date) return startPractice(id,date);
    update(id,'deadline');
    if(lang==='Hindi') return 'किस दिन तक आप तैयार होना चाहेंगे? कोई तारीख तय नहीं है तो वह भी ठीक है।';
    return 'Is there a date you’re getting ready for? You can say Friday, in two weeks, or no deadline.';
  }
  if(j.stage==='deadline') {
    const date=targetDate(text,now);
    return date?startPractice(id,date):'What day should we aim for? Say a weekday, in how many days, or “no deadline”.';
  }
  if (/not now|^later\b|^thanks|अभी नहीं/i.test(text)) {
    db.prepare('UPDATE wa_journey SET next_at=?,is_requested=0 WHERE learner=?').run(j.daily_time?nextTime(j.daily_time,now,true):null,id);
    return 'Of course. Say “call” whenever you’re ready.';
  }
  if (/\b(at|tomorrow|daily|every day|each day|morning|evening)\b|बजे/i.test(text)) {
    const time=parseCallTime(text).time;
    if(!time) return 'What time works for you? For example, “tomorrow at 6 AM” or “daily at 8 PM”, India time.';
    const daily=/daily|every day|each day/i.test(text);
    if(daily && (time<'08:00'||time>'21:30')) return 'Daily reminders run from 8 AM to 9:30 PM India time. What time in that window works?';
    db.prepare('UPDATE wa_journey SET next_at=?,daily_time=?,is_requested=? WHERE learner=?').run(nextTime(time,now,/tomorrow/i.test(text)),daily?time:j.daily_time,daily?0:1,id);
    return (daily?'I’ll ask you each day at ':'I’ll send your call link at ')+time+' India time.';
  }
  if(/^(yes|sure|ok(?:ay)?|call\b|start\b|ready\b|haan|हाँ|हां|कॉल)/i.test(text)) return invitation(id,now);
  return 'Ready to practise? Say “call me now”, “later”, or “daily at 8 PM”.';
}
export const journeyReply=db.transaction((id,raw,voice,now=Date.now())=>{
  const j=db.prepare('SELECT * FROM wa_journey WHERE learner=?').get(id);
  if(!j) return null;
  const text=String(raw||'').trim().slice(0,2000);
  const reply=respond(j,text,now);
  if(j.stage==='goal'||j.stage==='deadline') messages.add({userId:id,role:'user',text,meta:{voice,typed:!voice,channel:'whatsapp'}});
  return reply;
});
export function queueDue(now) {
  const rows=db.prepare(`SELECT j.*,e.phone FROM wa_journey j JOIN enrollments e ON e.learner=j.learner WHERE next_at<=? LIMIT 25`).all(now);
  for(const j of rows) {
    const date=indiaDate(now);
    const clock=new Date(now+indiaOffset).toISOString().slice(11,16);
    if(now-j.next_at<15*60000 && (j.is_requested || (j.last_prompt!==date && clock>='08:00' && clock<='21:30'))) {
      const user=users.get(j.learner);
      const text=!j.is_requested && !allowance(user,now).reason
        ? 'Ready to practise for '+({job:'your interview',study:'your studies',abroad:'life abroad',personal:'everyday conversations'}[user.goal_category] || 'your goal')+'? Say “call” when you’re ready.'
        :invitation(j.learner,now);
      db.prepare("INSERT INTO outbound_notes(phone,payload,type,available,expires) VALUES(?,?,'prompt',?,?)").run(j.phone,text,now,now+15*60000);
    }
    db.prepare('UPDATE wa_journey SET next_at=?,last_prompt=?,is_requested=0 WHERE learner=?').run(j.daily_time?nextTime(j.daily_time,now):null,date,j.learner);
  }
}

export function queuePracticeRecap(user, call, recap, seconds) {
  const j=db.prepare("SELECT e.phone FROM enrollments e JOIN wa_journey j ON j.learner=e.learner WHERE e.learner=? AND j.stage='ready'").get(user.id);
  if(!j || messages.listCall(call.id,1000).some(m=>m.meta?.special==='crisis')) return;
  db.prepare('INSERT OR IGNORE INTO plans(user_id,page_token,created_at) VALUES(?,?,?)').run(user.id,randomBytes(24).toString('hex'),call.started_at);
  const plan=db.prepare('SELECT page_token FROM plans WHERE user_id=?').get(user.id);
  const bank=allowance(user);
  const left=bank.mode==='paid'?bank.balanceSeconds:bank.trialCallsLeft*bank.trialSeconds;
  const lines=['Practice complete · '+Math.floor(seconds/60)+'m '+seconds%60+'s.'];
  if(recap?.phrases?.[0]) lines.push('You practised: “'+recap.phrases[0]+'”.');
  if(recap?.newWords?.[0]) lines.push('New phrase: '+recap.newWords[0]+'.');
  lines.push(Math.floor(left/60)+' practice minutes left.',origin()+'/u/'+plan.page_token,'Want a daily invitation? Reply with a time, like “daily at 8 PM”.');
  db.prepare("INSERT INTO outbound_notes(phone,payload,type,available,expires) VALUES(?,?,'recap',?,?)").run(j.phone,lines.join('\n'),Date.now(),Date.now()+day);
}
