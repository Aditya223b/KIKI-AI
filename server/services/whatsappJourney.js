import { createHash, randomBytes } from 'node:crypto';
import { db, users, messages } from '../db.js';
import { deadline, keywordGoal } from './goalInputs.js';
import { parseCallTime } from './firstRun.js';
import { checkGuardrails, LINES } from './guardrails.js';
import { allowance } from './minutesBank.js';
import { quotePlans } from './quotes.js';
import { dashboardLink } from './callLink.js';
import { rules } from './policy.js';

db.exec(`CREATE TABLE IF NOT EXISTS wa_journey (
  learner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, stage TEXT NOT NULL,
  next_at INTEGER, daily_time TEXT, last_prompt TEXT, is_requested INTEGER DEFAULT 0);
  CREATE INDEX IF NOT EXISTS wa_due ON wa_journey(next_at);
  CREATE TABLE IF NOT EXISTS wa_links (digest TEXT PRIMARY KEY, learner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);`);
// Learner call settings from the dashboard. Quiet hours run overnight from quiet_start to
// quiet_end (India time): no unprompted message then, nor while paused.
export const QUIET_START = rules.quietStart, QUIET_END = rules.quietEnd;
{
  const cols = new Set(db.prepare('PRAGMA table_info(wa_journey)').all().map(c => c.name));
  if (!cols.has('quiet_start')) db.exec(`ALTER TABLE wa_journey ADD COLUMN quiet_start TEXT DEFAULT '${QUIET_START}'`);
  if (!cols.has('quiet_end')) db.exec(`ALTER TABLE wa_journey ADD COLUMN quiet_end TEXT DEFAULT '${QUIET_END}'`);
  if (!cols.has('paused')) db.exec('ALTER TABLE wa_journey ADD COLUMN paused INTEGER NOT NULL DEFAULT 0');
  // One renewal reminder per plan end ("planId:endsAt"), and one trial-ended message.
  if (!cols.has('renewal_for')) db.exec('ALTER TABLE wa_journey ADD COLUMN renewal_for TEXT');
  if (!cols.has('trial_notice')) db.exec('ALTER TABLE wa_journey ADD COLUMN trial_notice INTEGER NOT NULL DEFAULT 0');
}
// True when clock (HH:MM) falls in the quiet window; the window may wrap past midnight.
export function inQuietHours(clock, start = QUIET_START, end = QUIET_END) {
  if (!start || !end || start === end) return false;
  return start < end ? clock >= start && clock < end : clock >= start || clock < end;
}
export const intro = 'Hi, I’m Kiki, your AI English speaking partner. Are you 18 or older? Send me a short voice note to say yes or no.';
const goalPrompt = 'Tell me in a voice note: why would you like to feel more confident speaking English? You can speak English, Hindi, or whichever language feels easiest.';
const goalQuestions = {
  English: goalPrompt,
  Hindi: 'एक छोटा वॉइस नोट भेजिए। आप किस मौके पर अंग्रेज़ी बोलने में ज़्यादा आत्मविश्वास चाहते हैं?',
  Tamil: 'எந்தச் சூழலில் ஆங்கிலம் பேசத் தன்னம்பிக்கை வேண்டும்? ஒரு குரல் செய்தியில் சொல்லுங்கள்.',
  Telugu: 'ఎలాంటి సందర్భంలో ఇంగ్లీష్ మరింత ధైర్యంగా మాట్లాడాలనుకుంటున్నారు? వాయిస్ నోట్ పంపండి.',
};
const deadlineQuestions = {
  English: 'Is there a date you’re getting ready for? You can say Friday, in two weeks, or no deadline.',
  Hindi: 'किस दिन तक आप तैयार होना चाहेंगे? कोई तारीख तय नहीं है तो वह भी ठीक है।',
  Tamil: 'எந்தத் தேதிக்குள் தயாராக விரும்புகிறீர்கள்? தேதி எதுவும் இல்லை என்றாலும் பரவாயில்லை.',
  Telugu: 'మీరు ఎప్పటిలోగా సిద్ధంగా ఉండాలనుకుంటున్నారు? గడువు లేకపోయినా పరవాలేదు.',
};
function replyLanguage(text, fallback='English') {
  if (/[\u0900-\u097f]|\b(?:mujhe|mera|meri|naukri|haan)\b/i.test(text)) return 'Hindi';
  if (/[\u0b80-\u0bff]/.test(text)) return 'Tamil';
  if (/[\u0c00-\u0c7f]/.test(text)) return 'Telugu';
  return fallback;
}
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
    return 'Your practice allowance is used up for now. Here’s how to keep practising: '+dashboardLink(id,'#plans');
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
  if (/தேதி இல்லை|கெடு இல்லை|గడువు లేదు|తేదీ లేదు|कोई तारीख तय नहीं|कोई समय सीमा नहीं|कोई डेडलाइन नहीं|no (?:fixed |specific )?(?:deadline|date)|no rush|कोई तारीख नहीं|koi (?:date|deadline) nahi/i.test(text)) return {deadline_date:null,plan_length_days:7};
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
  if (lang==='Tamil') return 'ஐந்து நிமிடம் சேர்ந்து பேசிப் பயிற்சி செய்யலாமா?';
  if (lang==='Telugu') return 'ఐదు నిమిషాలు కలిసి మాట్లాడి సాధన చేద్దామా?';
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
    db.prepare('UPDATE wa_journey SET paused=1,next_at=NULL,is_requested=0 WHERE learner=?').run(id);
    db.prepare("DELETE FROM outbound_notes WHERE type='prompt' AND phone IN (SELECT phone FROM enrollments WHERE learner=?)").run(id);
    return 'Reminders are paused. You can message me when you want to practise.';
  }
  if(j.stage==='underage') return 'Kiki practice is available to adults aged 18 and over.';
  if(j.stage==='age') {
    // Read the age declaration separately from the learner's reason for practising.
    const declaration=text.normalize('NFKC').replace(/[०-९]/g,c=>String('०१२३४५६७८९'.indexOf(c)));
    const ageMatch=declaration.match(/(?:i(?:’m|'m| am)|aged?)\s+(\d{1,2})\b|\b(\d{1,2})\s*(?:years? old|साल)|^(\d{1,2})[.!]?$/i);
    const age=ageMatch?Number(ageMatch.slice(1).find(Boolean)):null;
    if ((age!==null && age<18) || /^(?:no|nope|nahi|nahin)\b|^(?:नहीं|இல்லை|కాదు)|\b(?:under ?18|a minor|not (?:yet )?(?:18|an adult))\b/i.test(declaration)) {
      update(id,'underage'); return 'Kiki practice is available to adults aged 18 and over.';
    }
    const yes=/^(?:yes|yeah|yep|haan)\b|^(?:हाँ|हां|ஆம்|అవును)|^(?:i am|i’m|i'm) an adult\b|^18\+$/i;
    if (!(age>=18) && !yes.test(declaration)) return intro;
    db.prepare('UPDATE users SET adult_at=? WHERE id=?').run(new Date(now).toISOString(),id);
    update(id,'goal');
    // A voice note can answer several questions in one breath.
    const clauses=text.split(/(?:[,;.!?।]+|\s+and\s+(?=I\b))\s*/i);
    const goal=clauses.slice(1).filter(part=>part.trim() && !/^(?:i(?: am|’m|'m) )?(?:an adult|\d{1,2}(?: years? old)?|not a minor)$/i.test(part.trim())).join(' ').trim();
    if (goal && /english|speak|confiden|interview|exam|job|work|study|visa|नौकरी|इंटरव्यू|अंग्रेज़ी|வேலை|ఉద్యోగ/i.test(goal)) {
      messages.add({userId:id,role:'user',text,meta:{voice:j.voice,typed:!j.voice,channel:'whatsapp'}});
      return respond({...j,stage:'goal'},goal,now);
    }
    return goalQuestions[replyLanguage(text)];
  }
  if(j.stage==='goal' || j.stage==='goal_after_date') {
    const lang=replyLanguage(text);
    if(text.length<3 || /^(hi|hello|thanks|can you hear me|am i audible|hi,? i.?m audible|yes|okay|नमस्ते|வணக்கம்|నమస్కారం)[?!. ]*$/i.test(text)) return goalQuestions[lang];
    const date=targetDate(text,now);
    const dateOnly=/^(?:(?:by|on|in) )?(?:this |next )?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|\d{4}-\d{2}-\d{2}|(?:\d+|one|two|three) (?:days?|weeks?|months?)|no (?:fixed )?(?:deadline|date)|शुक्रवार|कल|कोई तारीख तय नहीं)[.!?। ]*$/i;
    if(date && dateOnly.test(text)) {
      db.prepare('UPDATE users SET deadline_date=?,plan_length_days=? WHERE id=?').run(date.deadline_date,date.plan_length_days,id);
      update(id,'goal_after_date');
      return goalQuestions[lang];
    }
    db.prepare('UPDATE users SET goal=?,goal_text=?,goal_category=?,comfort_language=?,mother_tongue=? WHERE id=?').run(text,text,keywordGoal(text),lang,lang,id);
    const prior=users.get(id);
    if(date || j.stage==='goal_after_date') return startPractice(id,date || prior);
    update(id,'deadline');
    const acknowledgement = lang==='English' && /nervous|underconfident|freeze|not (?:very )?(?:fluent|confident)/i.test(text)
      ? 'We can take it slowly. ' : '';
    return acknowledgement + deadlineQuestions[lang];
  }
  if(j.stage==='deadline') {
    const date=targetDate(text,now);
    return date?startPractice(id,date):deadlineQuestions[users.get(id).comfort_language] || deadlineQuestions.English;
  }
  if (/not now|^later\b|^thanks|अभी नहीं/i.test(text)) {
    db.prepare('UPDATE wa_journey SET next_at=?,is_requested=0 WHERE learner=?').run(j.daily_time?nextTime(j.daily_time,now,true):null,id);
    return 'Of course. Say “call” whenever you’re ready.';
  }
  if (/\b(at|tomorrow|daily|every day|each day|morning|evening)\b|बजे/i.test(text)) {
    const time=parseCallTime(text).time;
    if(!time) return 'What time works for you? For example, “tomorrow at 6 AM” or “daily at 8 PM”, India time.';
    const daily=/daily|every day|each day/i.test(text);
    const quietStart=j.quiet_start||QUIET_START, quietEnd=j.quiet_end||QUIET_END;
    if(daily && inQuietHours(time,quietStart,quietEnd)) return 'Daily reminders stay outside your quiet hours ('+quietStart+'–'+quietEnd+' India time). What time outside them works?';
    // Asking for a time also resumes paused reminders; a one-off time goes through quiet hours once.
    db.prepare('UPDATE wa_journey SET next_at=?,daily_time=?,is_requested=?,paused=0 WHERE learner=?').run(nextTime(time,now,/tomorrow/i.test(text)),daily?time:j.daily_time,daily?0:1,id);
    return (daily?'I’ll ask you each day at ':'I’ll send your call link at ')+time+' India time.';
  }
  if(/^(yes|sure|ok(?:ay)?|call\b|start\b|ready\b|haan|हाँ|हां|कॉल)/i.test(text)) return invitation(id,now);
  return 'Ready to practise? Say “call me now”, “later”, or “daily at 8 PM”.';
}
export const journeyReply=db.transaction((id,raw,voice,now=Date.now())=>{
  const j=db.prepare('SELECT * FROM wa_journey WHERE learner=?').get(id);
  if(!j) return null;
  const text=String(raw||'').trim().slice(0,2000);
  const reply=respond({...j,voice},text,now);
  if(['goal','goal_after_date','deadline'].includes(j.stage)) messages.add({userId:id,role:'user',text,meta:{voice,typed:!voice,channel:'whatsapp'}});
  return reply;
});
// Offers on WhatsApp, both unprompted (so never while paused, in quiet hours, or after
// today's unprompted message): the trial-ended message and the renewal reminder 2 days
// before a plan ends. Prepaid plans only: these quote the next plan, nothing renews itself.
const shortDate=date=>new Date(date+'T12:00:00+05:30').toLocaleDateString('en-IN',{day:'numeric',month:'short',timeZone:'Asia/Kolkata'});
function unpromptedOk(j,now) {
  const clock=new Date(now+indiaOffset).toISOString().slice(11,16);
  return !j.paused && j.last_prompt!==indiaDate(now) && !inQuietHours(clock,j.quiet_start||QUIET_START,j.quiet_end||QUIET_END);
}
function sendOffer(j,text,set,now) {
  db.prepare("INSERT INTO outbound_notes(phone,payload,type,available,expires) VALUES(?,?,'offer',?,?)").run(j.phone,text,now,now+day);
  db.prepare('UPDATE wa_journey SET last_prompt=?,'+set+' WHERE learner=?').run(indiaDate(now),j.key ?? 1,j.learner);
}
export function queueOffers(now=Date.now()) {
  const renewals=db.prepare(`SELECT j.*,e.phone,p.id plan_id,p.ends_at FROM wa_journey j JOIN enrollments e ON e.learner=j.learner
    JOIN minute_plans p ON p.id=(SELECT max(id) FROM minute_plans WHERE user_id=j.learner)
    WHERE p.kind='plan' AND p.ends_at>? AND p.ends_at<=? AND coalesce(j.renewal_for,'')!=(p.id||':'||p.ends_at) AND j.paused=0 LIMIT 25`)
    .all(now,now+2*day);
  for(const j of renewals) {
    if(!unpromptedOk(j,now)) continue;
    const user=users.get(j.learner);
    const lastDay=indiaDate(j.ends_at-1);
    // A deadline after this plan ends gets a deadline plan; otherwise the 30-day plan.
    const q=quotePlans(user.deadline_date && user.deadline_date>lastDay ? user : {...user,deadline_date:null},now);
    const p=q.plans.find(x=>x.id===q.recommended);
    sendOffer({...j,key:j.plan_id+':'+j.ends_at},'Your Kiki plan ends on '+shortDate(lastDay)+'. Want to keep going? '+p.label+': '+p.days+' days · '+p.minutesPerDay+
      ' min a day · ₹'+p.priceInr+'. It’s a one-time payment, nothing renews by itself: '+dashboardLink(j.learner,'#plans'),'renewal_for=?',now);
  }
  const trials=db.prepare(`SELECT j.*,e.phone FROM wa_journey j JOIN enrollments e ON e.learner=j.learner
    WHERE j.trial_notice=0 AND j.paused=0 AND NOT EXISTS (SELECT 1 FROM minute_plans p WHERE p.user_id=j.learner)
    AND EXISTS (SELECT 1 FROM calls c JOIN call_minutes m ON m.call_id=c.id WHERE c.user_id=j.learner AND c.ended_at IS NOT NULL)
    AND ((SELECT count(*) FROM call_minutes m WHERE m.user_id=j.learner AND m.plan_id IS NULL)>=?
      OR (SELECT min(c.started_at) FROM calls c JOIN call_minutes m ON m.call_id=c.id WHERE c.user_id=j.learner)<?) LIMIT 25`)
    .all(allowance({id:''},now).trialLimit,new Date(now-7*day).toISOString());
  for(const j of trials) {
    if(!unpromptedOk(j,now)) continue;
    const reason=allowance(users.get(j.learner),now).reason;
    if(reason!=='trial_used' && reason!=='trial_expired') continue;
    sendOffer(j,'Your free trial is complete 🎉 Here’s how you can keep practising every day: '+dashboardLink(j.learner,'#plans'),'trial_notice=?',now);
  }
}
let lastOffers=0;
export function queueDue(now) {
  if(Math.abs(now-lastOffers)>=60000) { lastOffers=now; queueOffers(now); }
  const rows=db.prepare(`SELECT j.*,e.phone FROM wa_journey j JOIN enrollments e ON e.learner=j.learner WHERE next_at<=? LIMIT 25`).all(now);
  for(const j of rows) {
    const date=indiaDate(now);
    const clock=new Date(now+indiaOffset).toISOString().slice(11,16);
    // A time the learner asked for always goes out. Anything unprompted: never while paused,
    // never in quiet hours, at most once a day.
    const unprompted=!j.is_requested;
    const allowed=!unprompted || (!j.paused && j.last_prompt!==date && !inQuietHours(clock,j.quiet_start||QUIET_START,j.quiet_end||QUIET_END));
    if(now-j.next_at<15*60000 && allowed) {
      const user=users.get(j.learner);
      const text=!j.is_requested && !allowance(user,now).reason
        ? 'Ready to practise for '+({job:'your interview',study:'your studies',abroad:'life abroad',personal:'everyday conversations'}[user.goal_category] || 'your goal')+'? Say “call” when you’re ready.'
        :invitation(j.learner,now);
      db.prepare("INSERT INTO outbound_notes(phone,payload,type,available,expires) VALUES(?,?,'prompt',?,?)").run(j.phone,text,now,now+15*60000);
      if(unprompted) j.last_prompt=date;
    }
    db.prepare('UPDATE wa_journey SET next_at=?,last_prompt=?,is_requested=0 WHERE learner=?').run(j.daily_time?nextTime(j.daily_time,now):null,j.last_prompt,j.learner);
  }
}

export function queuePracticeRecap(user, call, recap, seconds) {
  if(user.mentor_step!==6) return;
  const j=db.prepare("SELECT e.phone FROM enrollments e JOIN wa_journey j ON j.learner=e.learner WHERE e.learner=? AND j.stage='ready'").get(user.id);
  if(!j || messages.listCall(call.id,1000).some(m=>m.meta?.special==='crisis')) return;
  db.prepare('INSERT OR IGNORE INTO plans(user_id,page_token,created_at) VALUES(?,?,?)').run(user.id,randomBytes(24).toString('hex'),call.started_at);
  const bank=allowance(user);
  const left=bank.mode==='paid'?bank.balanceSeconds:bank.trialCallsLeft*bank.trialSeconds;
  const lines=['Practice complete · '+Math.floor(seconds/60)+'m '+seconds%60+'s.'];
  if(recap?.phrases?.[0]) lines.push('You practised: “'+recap.phrases[0]+'”.');
  if(recap?.newWords?.[0]) lines.push('New phrase: '+recap.newWords[0]+'.');
  const trialOver=bank.mode==='trial' && (bank.reason==='trial_used' || bank.reason==='trial_expired');
  if(trialOver) {
    // This is the one trial-ended message: it links straight to the plan card.
    lines.push('Your free trial is complete 🎉 Here’s how you can keep practising every day: '+dashboardLink(user.id,'#plans'));
    db.prepare('UPDATE wa_journey SET trial_notice=1 WHERE learner=?').run(user.id);
  } else lines.push(Math.floor(left/60)+' practice minutes left.','Your dashboard (scores, plan, minutes): '+dashboardLink(user.id));
  lines.push('Want a daily invitation? Reply with a time, like “daily at 8 PM”.');
  db.prepare("INSERT INTO outbound_notes(phone,payload,type,available,expires) VALUES(?,?,'recap',?,?)").run(j.phone,lines.join('\n'),Date.now(),Date.now()+day);
}

// Call settings for the dashboard, or null if this learner has no WhatsApp reminders.
export function journeySettings(id) {
  const j=db.prepare('SELECT * FROM wa_journey WHERE learner=?').get(id);
  return j ? {dailyTime:j.daily_time||null,quietStart:j.quiet_start||QUIET_START,quietEnd:j.quiet_end||QUIET_END,paused:Boolean(j.paused)} : null;
}
// Saves dashboard settings (already validated). Pausing drops queued reminders; the next
// daily reminder is rescheduled from the new time.
export const saveJourneySettings=db.transaction((id,{dailyTime,quietStart,quietEnd,paused},now=Date.now())=>{
  const j=db.prepare('SELECT * FROM wa_journey WHERE learner=?').get(id);
  if(!j) return false;
  const next={daily_time:dailyTime===undefined?j.daily_time:dailyTime,quiet_start:quietStart??j.quiet_start,
    quiet_end:quietEnd??j.quiet_end,paused:paused===undefined?j.paused:paused?1:0};
  const nextAt=j.is_requested&&j.next_at?j.next_at:next.daily_time?nextTime(next.daily_time,now):null;
  db.prepare('UPDATE wa_journey SET daily_time=?,quiet_start=?,quiet_end=?,paused=?,next_at=? WHERE learner=?')
    .run(next.daily_time,next.quiet_start,next.quiet_end,next.paused,nextAt,id);
  if(next.paused) db.prepare("DELETE FROM outbound_notes WHERE type='prompt' AND phone IN (SELECT phone FROM enrollments WHERE learner=?)").run(id);
  return true;
});

// One WhatsApp message to a learner, through whichever worker outbox reaches them:
// verified-signup learners by phone (outbound_notes), WhatsApp-onboarded ones by id (wa_outbox).
export function queueLearnerNote(id, text, type='note', now=Date.now()) {
  const enrolled=db.prepare('SELECT phone FROM enrollments WHERE learner=?').get(id);
  if(enrolled) {
    db.prepare('INSERT INTO outbound_notes(phone,payload,type,available,expires) VALUES(?,?,?,?,?)').run(enrolled.phone,text,type,now,now+day);
    return true;
  }
  const exists=t=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  if(exists('wa_learners') && exists('wa_outbox') && db.prepare('SELECT 1 FROM wa_learners WHERE learner=?').get(id)) {
    db.prepare('INSERT INTO wa_outbox(learner,payload,available,expires) VALUES(?,?,?,?)').run(id,JSON.stringify({text}),now,now+day);
    return true;
  }
  return false;
}
