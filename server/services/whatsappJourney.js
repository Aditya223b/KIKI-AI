import { saveJourneyCard, goalCommand, proposeGoal, pendingGoal } from './journeyCard.js';
import { createHash, randomBytes } from 'node:crypto';
import { db, users, messages } from '../db.js';
import { deadline, keywordGoal } from './goalInputs.js';
import { parseCallTime } from './firstRun.js';
import { checkGuardrails, LINES, blockedLine } from './guardrails.js';
import { logSafety } from './safety.js';
import { bankLimits } from './minutesBank.js';
import { allowance, minutesLeft } from './minutesBank.js';
import { link } from './callLink.js';
import { readCommand, say, logOutbound, queueNote, planUnprompted, inQuietHours as quiet, indiaDate as dayOf } from './messaging.js';
import { isSensitive } from './sensitive.js';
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
  if (!cols.has('call_pending')) db.exec('ALTER TABLE wa_journey ADD COLUMN call_pending INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('paused')) db.exec('ALTER TABLE wa_journey ADD COLUMN paused INTEGER NOT NULL DEFAULT 0');
  // One renewal reminder per plan end ("planId:endsAt"), and one trial-ended message.
  if (!cols.has('renewal_for')) db.exec('ALTER TABLE wa_journey ADD COLUMN renewal_for TEXT');
  if (!cols.has('trial_notice')) db.exec('ALTER TABLE wa_journey ADD COLUMN trial_notice INTEGER NOT NULL DEFAULT 0');
}
// True when clock (HH:MM) falls in the quiet window (services/messaging.js).
export const inQuietHours = quiet;
const AGE = rules.minimumAge;
export const intro = 'Hi, I’m Kiki, your AI English speaking partner. Are you '+AGE+' or older? Send me a short voice note to say yes or no.';
// A kind "no": Kiki is for adults, and the journey stops here.
const adultsOnly = 'Thank you for telling me. Kiki is only for adults aged '+AGE+' and over, so we can’t practise together. Take care 🌼';
const firstCallMinutes = () => bankLimits().trialMinutes;
const minuteWords = ['zero','one','two','three','four','five','six','seven','eight','nine','ten'];
const minuteWordsHi = ['शून्य','एक','दो','तीन','चार','पाँच','छह','सात','आठ','नौ','दस'];
const goalPrompt = 'What brought you here today? Send me a voice note, or say “call me” and we can talk it through.';
const goalQuestions = {
  English: goalPrompt,
  Hindi: 'एक छोटा वॉइस नोट भेजिए। आज आप किस बारे में बात करना चाहेंगे?',
  Tamil: 'இன்று எதைப் பற்றிப் பேச விரும்புகிறீர்கள்? ஒரு குரல் செய்தியில் சொல்லுங்கள்.',
  Telugu: 'ఈ రోజు మీరు ఏ విషయం గురించి మాట్లాడాలనుకుంటున్నారు? వాయిస్ నోట్ పంపండి.',
};
const deadlineQuestions = {
  English: 'Is there a date you’re getting ready for? You can say Friday, in two weeks, or no deadline.',
  Hindi: 'किस दिन तक आप तैयार होना चाहेंगे? कोई तारीख तय नहीं है तो वह भी ठीक है।',
  Tamil: 'எந்தத் தேதிக்குள் தயாராக விரும்புகிறீர்கள்? தேதி எதுவும் இல்லை என்றாலும் பரவாயில்லை.',
  Telugu: 'మీరు ఎప్పటిలోగా సిద్ధంగా ఉండాలనుకుంటున్నారు? గడువు లేకపోయినా పరవాలేదు.',
};
// An input language or an ASR spelling is not a request to change Kiki's language.
function requestedLanguage(text) {
  const match=text.trim().match(/^(?:please )?(?:(?:can (?:we|you)|let['’]s|i (?:want to|would like to)) )?(?:speak|talk|reply|respond|continue|switch)(?: to me)? (?:only )?(?:(?:in|to) )?(english|hindi|tamil|telugu)(?: only)?(?: please)?[.!? ]*$/i);
  return match && match[1][0].toUpperCase()+match[1].slice(1).toLowerCase();
}
const offer = () => 'Shall we practise that together on a friendly '+(minuteWords[firstCallMinutes()]||firstCallMinutes())+'-minute browser call? Say “call me now”, or tell me a time.';
const origin = () => process.env.KIKI_PUBLIC_ORIGIN || 'http://localhost:3000';
const hour = 3600000;
const day = 24 * hour;
const indiaOffset = 5.5 * hour;
const hash = value => createHash('sha256').update(value).digest('hex');
const indiaDate = now => new Date(now + indiaOffset).toISOString().slice(0,10);
export function joinJourney(id) {
  const added=db.prepare("INSERT OR IGNORE INTO wa_journey(learner,stage) VALUES(?,'age')").run(id).changes;
  if(added) db.prepare("UPDATE users SET comfort_language='English' WHERE id=?").run(id);
  return added;
}
export function welcomeAdult(id, adultAt) {
  const user=users.get(id);
  const stage=db.prepare('SELECT stage FROM wa_journey WHERE learner=?').get(id)?.stage;
  if (!['age','goal','goal_after_date','deadline'].includes(stage)) return null;
  db.prepare('UPDATE users SET adult_at=coalesce(adult_at,?) WHERE id=?').run(adultAt,id);
  startPractice(id,user);
  return 'Hey, I’m Kiki, your AI English buddy! How’s it going? Fancy a quick call? Say “call me now”, or tell me a time that works for you.';
}
function update(id, stage) {
  db.prepare('UPDATE wa_journey SET stage=? WHERE learner=?').run(stage,id);
}
// The call link (made when the message is sent), or the plan page when no minutes are left.
function invitation(id, now) {
  const user = users.get(id);
  if(allowance(user,now).reason==='daily_cap') return 'That’s our practice time for today. Let’s chat again tomorrow. '+link('me');
  return allowance(user, now).reason ? say(user, 'noMinutes') : say(user, 'invite');
}
export function redeem(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return null;
  return db.prepare('DELETE FROM wa_links WHERE digest=? AND expires>? RETURNING learner').get(hash(key),Date.now())?.learner;
}
export function targetDate(text, now) {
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
    mother_tongue=coalesce(mother_tongue,comfort_language,'English'),preferred_minutes=5,mentor_step=6,onboarding_step='ready',onboarded=1,start_dial=coalesce(start_dial,dial)
    WHERE id=?`).run(when.deadline_date,when.plan_length_days,id);
  update(id,'ready');
  const lang=users.get(id).comfort_language;
  if(lang==='Hindi') return 'क्या हम '+(minuteWordsHi[firstCallMinutes()]||firstCallMinutes())+' मिनट इसकी प्रैक्टिस करें? अभी शुरू करने के लिए “कॉल करो” कहिए, या अपना समय बताइए।';
  if (lang==='Tamil') return firstCallMinutes()+' நிமிடம் சேர்ந்து பேசிப் பயிற்சி செய்யலாமா?';
  if (lang==='Telugu') return firstCallMinutes()+' నిమిషాలు కలిసి మాట్లాడి సాధన చేద్దామా?';
  return offer();
}
function respond(j,text,now) {
  const id=j.learner;
  const risk=checkGuardrails(text);
  if(risk.type==='crisis') { logSafety({userId:id,channel:'whatsapp',kind:'crisis'}); return LINES.crisis; }
  // Off-topic (romance, medical, legal, money, politics…): one kind line, then back to practice.
  if(risk.type==='blocked') return blockedLine(risk.topic,users.get(id)?.comfort_language||'English',1);
  const command=readCommand(text,now);
  const user=users.get(id);
  if (command?.type==='stop') {
    // Quiet until the learner writes again (or turns Kiki back on in settings).
    db.prepare('UPDATE wa_journey SET paused=1,next_at=NULL,is_requested=0 WHERE learner=?').run(id);
    db.prepare("DELETE FROM outbound_notes WHERE type IN ('prompt','offer') AND phone IN (SELECT phone FROM enrollments WHERE learner=?)").run(id);
    return say(user,'paused');
  }
  // Any other message from the learner ends a pause.
  if (j.paused) db.prepare('UPDATE wa_journey SET paused=0 WHERE learner=?').run(id);
  if (command?.type==='human') return say(user,'human');
  if(j.stage==='underage') return adultsOnly;
  const goalReply=j.stage==='ready' && goalCommand(user,text);
  if(goalReply) return goalReply;
  const selected=requestedLanguage(text);
  const lang=selected || user.comfort_language || 'English';
  if(selected) {
    db.prepare('UPDATE users SET comfort_language=? WHERE id=?').run(selected,id);
    if(j.stage==='age') return intro;
    if(j.stage==='deadline') return deadlineQuestions[lang];
    if(j.stage==='ready') return lang==='English' ? offer() : say({...user,comfort_language:lang},'nudge');
    return goalQuestions[lang];
  }
  // A plain “yes” only answers the current question. An explicit request can interrupt it.
  const explicitCall = /\b(?:call me|call now|call please|let[’']?s (?:talk|call)|(?:can|could|shall) we (?:talk|call)|(?:start|join|have) (?:a |the )?(?:browser )?call)\b|^call[.!? ]*$|कॉल करो/i.test(text);
  const declines = /\b(?:not now|later|do not call|don[’']t (?:want (?:a |to )?)?call|no call)\b/i.test(text);
  const wantsCall = explicitCall && !declines && command?.type!=='time';
  if(declines && j.call_pending) db.prepare('UPDATE wa_journey SET call_pending=0 WHERE learner=?').run(id);
  const enterCall = () => {
    if(j.stage!=='ready') startPractice(id,user);
    db.prepare('UPDATE wa_journey SET call_pending=0 WHERE learner=?').run(id);
    return invitation(id,now);
  };
  if(j.stage!=='age' && wantsCall) return enterCall();
  if(j.stage==='age') {
    // Read the age declaration separately from the learner's reason for practising.
    const declaration=text.normalize('NFKC').replace(/[०-९]/g,c=>String('०१२३४५६७८९'.indexOf(c)));
    const ageMatch=declaration.match(/(?:i(?:’m|'m| am)|aged?)\s+(\d{1,2})\b|\b(\d{1,2})\s*(?:years? old|साल)|^(\d{1,2})[.!]?$/i);
    const age=ageMatch?Number(ageMatch.slice(1).find(Boolean)):null;
    if ((age!==null && age<AGE) || /^(?:no|nope|nahi|nahin)\b|^(?:नहीं|இல்லை|కాదు)|\b(?:a minor|not (?:yet )?an adult)\b/i.test(declaration) ||
        new RegExp('\\b(?:under ?'+AGE+'|not (?:yet )?'+AGE+')\\b','i').test(declaration)) {
      update(id,'underage'); return adultsOnly;
    }
    const yes=new RegExp('^(?:yes|yeah|yep|haan)\\b|^(?:हाँ|हां|ஆம்|అవును)|^(?:i am|i’m|i\'m) an adult\\b|^'+AGE+'\\+$','i');
    if (!(age>=AGE) && !yes.test(declaration)) {
      if(wantsCall) db.prepare('UPDATE wa_journey SET call_pending=1 WHERE learner=?').run(id);
      return wantsCall || (j.call_pending && !declines)
        ? 'Yes, we can talk. Before I send your browser-call link, are you '+AGE+' or older?' : intro;
    }
    db.prepare('UPDATE users SET adult_at=? WHERE id=?').run(new Date(now).toISOString(),id);
    if(wantsCall || (j.call_pending && !declines)) return enterCall();
    update(id,'goal');
    // A voice note can answer several questions in one breath.
    const clauses=text.split(/(?:[,;.!?।]+|\s+and\s+(?=I\b))\s*/i);
    const goal=clauses.slice(1).filter(part=>part.trim() && !/^(?:i(?: am|’m|'m) )?(?:an adult|\d{1,2}(?: years? old)?|not a minor)$/i.test(part.trim())).join(' ').trim();
    if (goal && /english|speak|confiden|interview|exam|job|work|study|visa|नौकरी|इंटरव्यू|अंग्रेज़ी|வேலை|ఉద్యోగ/i.test(goal)) {
      messages.add({userId:id,role:'user',text,meta:{voice:j.voice,typed:!j.voice,channel:'whatsapp'}});
      return respond({...j,stage:'goal'},goal,now);
    }
    return goalQuestions[lang] || goalQuestions.English;
  }
  if(j.stage==='goal' || j.stage==='goal_after_date') {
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
  if (command?.type==='time') {
    const ask=command.ask;
    if(allowance(user,now).reason) return invitation(id,now);
    if(!ask) return say(user,'askTime');
    const quietStart=j.quiet_start||QUIET_START, quietEnd=j.quiet_end||QUIET_END;
    if(ask.daily && inQuietHours(ask.clock,quietStart,quietEnd)) return say(user,'dailyQuiet',quietStart,quietEnd);
    // A one-off time is sent even inside quiet hours, once, and doesn't count toward the daily limit.
    db.prepare('UPDATE wa_journey SET next_at=?,daily_time=?,is_requested=? WHERE learner=?')
      .run(ask.daily?null:ask.at,ask.daily?ask.clock:j.daily_time,ask.daily?0:1,id);
    if(ask.daily) db.prepare('UPDATE users SET call_time=? WHERE id=?').run(ask.clock,id);
    return say(user,'scheduled',ask);
  }
  if (command?.type==='later') {
    db.prepare('UPDATE wa_journey SET next_at=NULL,is_requested=0 WHERE learner=?').run(id);
    return say(user,'later');
  }
  if (declines) return say(user,'later');
  if (allowance(user,now).reason) return invitation(id,now);
  if (command?.type==='now') return invitation(id,now);
  return say(user,'nudge');
}
export const journeyReply=db.transaction((id,raw,voice,now=Date.now())=>{
  const j=db.prepare('SELECT * FROM wa_journey WHERE learner=?').get(id);
  if(!j) return null;
  const text=String(raw||'').trim().slice(0,2000);
  const reply=respond({...j,voice},text,now);
  logOutbound(id,'reply','learner_message',{now});
  if(['goal','goal_after_date','deadline'].includes(j.stage) && checkGuardrails(text).type!=='crisis') messages.add({userId:id,role:'user',text,meta:{voice,typed:!voice,channel:'whatsapp'}});
  return reply;
});
// Times the learner asked for go out at that time, even in quiet hours, and don't count toward
// the daily limit. Everything unprompted is planned in services/messaging.js (planUnprompted),
// at most once a minute.
export const queueOffers = planUnprompted;
let lastPlan=0;
export function queueDue(now) {
  const rows=db.prepare(`SELECT j.* FROM wa_journey j JOIN enrollments e ON e.learner=j.learner WHERE j.is_requested=1 AND j.next_at<=? LIMIT 25`).all(now);
  for(const j of rows) {
    if(now-j.next_at<rules.requestedWindowMs && !allowance(users.get(j.learner),now).reason)
      queueNote(j.learner,invitation(j.learner,now),'prompt',{kind:'requested_time',reason:'learner_asked',now,ttl:rules.requestedWindowMs});
    db.prepare('UPDATE wa_journey SET next_at=NULL,is_requested=0 WHERE learner=?').run(j.learner);
  }
  if(Math.abs(now-lastPlan)>=60000) { lastPlan=now; planUnprompted(now); }
}

export function queuePracticeRecap(user, call, recap, seconds) {
  if(user.mentor_step!==6) return;
  const j=db.prepare("SELECT e.phone FROM enrollments e JOIN wa_journey j ON j.learner=e.learner WHERE e.learner=? AND j.stage='ready'").get(user.id);
  if(!j || !recap || messages.listCall(call.id,1000).some(m=>m.meta?.special==='crisis')) return;
  db.prepare('INSERT OR IGNORE INTO plans(user_id,page_token,created_at) VALUES(?,?,?)').run(user.id,randomBytes(24).toString('hex'),call.started_at);
  const bank=allowance(user);
  const left=minutesLeft(user).minutes; // the same number as the call page and /me
  const lines=['Practice complete · '+Math.floor(seconds/60)+'m '+seconds%60+'s.',left+' practice minutes left.'];
  if(recap?.phrases?.[0] && !isSensitive(recap.phrases[0])) lines.push('You practised: “'+recap.phrases[0]+'”.');
  if(recap?.newWords?.[0] && !isSensitive(recap.newWords[0])) lines.push('New phrase: '+recap.newWords[0]+'.');
  const trialOver=bank.mode==='trial' && (bank.reason==='trial_used' || bank.reason==='trial_expired');
  if(trialOver) {
    // This is the one trial-ended message: it links straight to the plan card.
    lines.push('That was our first chat! Here’s your dashboard. I’m out of practice credits. Treat me to a coffee when you’d like another chat: '+link('me'));
    db.prepare('UPDATE wa_journey SET trial_notice=1 WHERE learner=?').run(user.id);
  } else lines.push('Your dashboard (scores, plan, minutes): '+link('me'));
  if(!bank.reason) lines.push('Want a daily invitation? Reply with a time, like “daily at 8 PM”.');
  // A recap answers the learner's own call: logged, never counted as unprompted.
  const changed=messages.listCall(call.id,1000).map(r=>r.meta?.journey?.newGoal).filter(Boolean).at(-1);
  if(changed) proposeGoal(user,changed);
  if(pendingGoal(user.id)) lines.push('You mentioned a different goal. Reply “confirm goal” to switch, or “keep my goal”.');
  const card=saveJourneyCard(users.get(user.id),call);
  const caption={Hindi:'आज की बातचीत का आपका सफ़र',Tamil:'இன்றைய உரையாடலில் உங்கள் முன்னேற்றம்',Telugu:'ఈ రోజు సంభాషణలో మీ పురోగతి'}[user.comfort_language];
  if(caption) lines.unshift(caption);
  queueNote(user.id,lines.join('\n'),'recap',{reason:'after_call',cardId:card?String(call.id):null});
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
  const nextAt=j.is_requested&&j.next_at?j.next_at:null;
  db.prepare('UPDATE wa_journey SET daily_time=?,quiet_start=?,quiet_end=?,paused=?,next_at=? WHERE learner=?')
    .run(next.daily_time,next.quiet_start,next.quiet_end,next.paused,nextAt,id);
  if(next.paused) db.prepare("DELETE FROM outbound_notes WHERE type IN ('prompt','offer') AND phone IN (SELECT phone FROM enrollments WHERE learner=?)").run(id);
  return true;
});

// One WhatsApp message to a learner, through whichever worker outbox reaches them:
// verified-signup learners by phone (outbound_notes), WhatsApp-onboarded ones by id (wa_outbox).
export function queueLearnerNote(id, text, type='note', now=Date.now()) {
  const enrolled=db.prepare('SELECT phone FROM enrollments WHERE learner=?').get(id);
  if(enrolled) {
    return queueNote(id,text,type,{now});
  }
  const exists=t=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  if(exists('wa_learners') && exists('wa_outbox') && db.prepare('SELECT 1 FROM wa_learners WHERE learner=?').get(id)) {
    db.prepare('INSERT INTO wa_outbox(learner,payload,available,expires) VALUES(?,?,?,?)').run(id,JSON.stringify({text}),now,now+day);
    logOutbound(id,type,type,{now});
    return true;
  }
  return false;
}
