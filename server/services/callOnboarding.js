// The WhatsApp handoff opens a call. The conversation fills the profile independently.
import { db } from '../db.js';
import { keywordGoal } from './goalInputs.js';
import { targetDate } from './whatsappJourney.js';
import { generateJSON } from './llm.js';
import { isSensitive } from './sensitive.js';
import { checkGuardrails } from './guardrails.js';

if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'call_profile'))
  db.exec('ALTER TABLE users ADD COLUMN call_profile TEXT');

const questions = {
  situation: 'What do you do these days?',
  goal: 'What would you like English to help you do?',
  timing: 'Is there a date or a milestone you have in mind?',
  cadence: 'How many days a week would you like us to chat?',
};
const fields = Object.keys(questions);
export function daysPerWeek(value='') {
  const days=['zero','one','two','three','four','five','six','seven'];
  if(/every day|daily|everyday/i.test(value)) return 7;
  const m=String(value).toLowerCase().match(/^(?:.*?\b)?([1-7]|one|two|three|four|five|six|seven)\b(?:\s+days?)?(?:\s+(?:a|per|each)\s+week)?[.! ]*$/);
  return m ? Number(m[1]) || days.indexOf(m[1]) : null;
}
const nextField = p => fields.find(k => !p[k]);
const safe = text => !isSensitive(text) && !checkGuardrails(text).type;

export function readCallProfile(user) {
  const p = JSON.parse(user.call_profile || '{}');
  if (user.goal_text && safe(user.goal_text)) {
    p.goal ||= user.goal_text;
    const situation = user.goal_text.match(/\bI (?:work (?:in|at|as)|study at|manage|run) [^.!?;,]{2,90}/i);
    if (situation) p.situation ||= situation[0];
    const difficulty = user.goal_text.match(/\bI (?:freeze|struggle|find it hard|feel nervous)\b[^.!?;,]{0,80}/i);
    if (difficulty) p.difficulty ||= difficulty[0];
  }
  if (user.deadline_date || user.plan_length_days) p.timing ||= user.deadline_date || 'no deadline';
  return p;
}
export function onboardingPrompt(profile, lang) {
  const field = nextField(profile);
  if (!field) return '';
  const translations = {
    Hindi:['आजकल आप क्या करते हैं?','अंग्रेज़ी आपके किस काम आएगी?','क्या कोई तारीख या खास मौका है?','हफ़्ते में कितने दिन बात करना चाहेंगे?'],
    Tamil:['இப்போது என்ன செய்கிறீர்கள்?','ஆங்கிலம் உங்களுக்கு எப்படி உதவும்?','ஏதேனும் முக்கிய நாள் இருக்கிறதா?','வாரத்தில் எத்தனை நாள் பேசலாம்?'],
    Telugu:['ఈ మధ్య ఏం చేస్తున్నారు?','ఇంగ్లీషు మీకు ఎలా ఉపయోగపడుతుంది?','ఏదైనా ప్రత్యేక తేదీ ఉందా?','వారానికి ఎన్ని రోజులు మాట్లాడాలనుకుంటున్నారు?'],
  };
  return translations[lang]?.[fields.indexOf(field)] || questions[field];
}
const skip = /^(?:skip(?: that)?|pass|rather not say|prefer not to say)[.! ]*$/i;
function duration(text) {
  const numbers = {five:5,ten:10,fifteen:15,twenty:20,thirty:30};
  const m = text.toLowerCase().match(/\b(\d{1,2}|five|ten|fifteen|twenty|thirty)\s*(?:minutes?|mins?)\b/);
  const n = m && (numbers[m[1]] || Number(m[1]));
  return n > 0 && n <= 60 ? n : null;
}
export async function onboardingAnswer(user, profile, spoken, useModel, history=[]) {
  const field=nextField(profile), p={...profile};
  const value=spoken.trim(), lang=user.comfort_language;
  let ack='', practice='', answer={};
  if(lang==='English' && /(?:what.*mean|what.*is|what.*a)\b.*\b(?:milestone|deadline)\b|(?:milestone|deadline).*mean/i.test(value)){
    return {profile:p,next:field,text:'A milestone is something you’re working towards, like giving a presentation. A deadline is the date you need to be ready.'};
  }
  // Recognise only unambiguous, single-purpose answers locally. Nuance, additional
  // details and follow-up questions still go to the conversational model.
  const simple=value.length<=85 && !/[?;,]|\b(and|but|because|also|what|why|which|how|actually)\b/i.test(value);
  const patterns={
    situation:/^I (?:work (?:as|at|in)|teach|study at|manage|run|am an? )/i,
    goal:/^(?:I (?:want|need|hope) to|(?:for |to prepare for )?(?:my |a |an )?(?:job interview|exam|interview))\b/i,
    timing:/^(?:no (?:deadline|date)|no rush|tomorrow|next week|in (?:\d+|one|two|three|four|five) (?:days?|weeks?|months?)|\d{4}-\d{2}-\d{2})[.! ]*$/i,
  };
  const simpleAnswer=simple && (field==='timing'||field==='cadence'||(!targetDate(value,Date.now()) && !daysPerWeek(value))) && (field==='cadence' ? daysPerWeek(value)>0 : patterns[field]?.test(value));
  if (useModel && !simpleAnswer && !skip.test(value) && safe(value)) {
    try {
      const {json}=await generateJSON({purpose:'call-onboarding',maxTokens:1600,temperature:0.25,
        system:`You are Kiki having a friendly first phone conversation. Respond in the learner's chosen language, English only if English. Return JSON {situation,goal,timing,cadence,difficulty,minutes,ack,practice,nextField,question}. Each of the six profile fields must be null or an exact short quote from this learner turn: goal is what they want to do, situation is their work/studies or a concrete setting, difficulty is a self-described obstacle or strength, timing is a target date/no deadline, cadence is days per week available, minutes is time available for daily practice. If they interrupt to ask about something from earlier, answer that question directly using the recent conversation. One answer can fill several fields. Never infer insecurity or a proficiency rating. A question is not a profile fact. Answer direct questions first. Leave ack empty for a routine choice or request. When they share something meaningful about work, studies or their goal, respond briefly to that detail. Avoid generic Okay or Got it. practice is one natural opening line for a role-play of the learner's real situation. Provide nextField and one conversational question for the first missing field in order situation, goal, timing, cadence. Make this question flow from their actual answer, and avoid suggesting they lack confidence unless they said so. Keep ack under eight words and omit practice until onboarding is complete. Use a brief, natural follow-up. Don't request repetition or announce an exercise.`,
        messages:[{role:'user',text:JSON.stringify({known:p,recentConversation:history,question:onboardingPrompt(p,lang),language:lang,learner:value})}]});
      answer=json||{};
      for(const key of ['ack','practice']) {
        const t=answer[key]; if(typeof t!=='string'||t.length>260||!safe(t)) continue;
        if(key==='ack') ack=t; else practice=t;
      }
    } catch { /* The same questions and profile work offline. */ }
  }
  for(const k of [...fields,'difficulty','minutes']) {
    const q=answer[k];
    if(typeof q==='string' && q.trim() && q.length<=240 && value.includes(q) && safe(q)) p[k]=q;
  }
  const dated=field==='timing' && /^(?:no|none|nope|not really|no date)[.! ]*$/i.test(value)
    ? {deadline_date:null,plan_length_days:7} : targetDate(value,Date.now());
  const mins=duration(value);
  if(field!=='cadence' && dated && safe(value)) p.timing=dated.deadline_date || 'no deadline';
  if(mins && (field==='minutes'||/daily|each day|every day|a day/i.test(value))) p.minutes=String(mins)+' minutes';
  if(skip.test(value)) p[field]='skipped';
  else if(!useModel || !Object.keys(answer).length) {
    if(!p[field] && safe(value) && !/[?？]$/.test(value) && !/^(?:hi|hello|yes|okay|thank you)[.! ]*$/i.test(value)
        && ['goal','situation','cadence','timing'].includes(field)) p[field]=value.slice(0,240);
  }
  if(field==='cadence' && !p.cadence && daysPerWeek(value)) p.cadence=value.slice(0,120);
  if(p.cadence) p.daysPerWeek=daysPerWeek(p.cadence);
  const next=nextField(p);
  const tailored=typeof answer.question==='string' && answer.nextField===next && answer.question.length<=200 && safe(answer.question);
  const question=next && tailored ? answer.question : onboardingPrompt(p,lang);
  return {profile:p, next:nextField(p), dated:field==='cadence'?null:dated, mins:duration(p.minutes||''), text:[ack, question || practice ||
    (p.goal && p.goal!=='skipped' ? 'Imagine we’re there now. What would you say first?' : 'What happened in your day today?')].filter(Boolean).join(' ')};
}
export function saveCallProfile(id,result) {
  const p=result.profile;
  db.prepare('UPDATE users SET call_profile=? WHERE id=?').run(JSON.stringify(p),id);
  if(p.goal && p.goal!=='skipped') db.prepare('UPDATE users SET goal=?,goal_text=?,goal_category=? WHERE id=?').run(p.goal,p.goal,keywordGoal(p.goal),id);
  if(p.timing && p.timing!=='skipped' && p.timing!=='no deadline' && !/^\d{4}-/.test(p.timing) && safe(p.timing))
    db.prepare('UPDATE users SET moment_text=coalesce(moment_text,?) WHERE id=?').run(p.timing,id);
  if(result.dated) db.prepare('UPDATE users SET deadline_date=?,plan_length_days=? WHERE id=?').run(result.dated.deadline_date,result.dated.plan_length_days,id);
  if(result.mins) db.prepare('UPDATE users SET preferred_minutes=? WHERE id=?').run(result.mins,id);
  db.prepare('UPDATE plans SET json=NULL WHERE user_id=?').run(id);
}
