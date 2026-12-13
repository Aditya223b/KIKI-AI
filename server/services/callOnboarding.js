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
  goal: 'What would you like us to talk through today?',
  situation: 'Where would you actually use that English, at work, in class, or somewhere else?',
  difficulty: 'Think of the last time that happened. Which part felt tricky, if any?',
  timing: 'Is there a particular day you’re getting ready for, or can we take our time?',
  minutes: 'On an ordinary day, how much time would you enjoy spending on this?',
};
const fields = Object.keys(questions);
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
    Hindi:['आज किस बारे में बात करना चाहेंगे?','आप अंग्रेज़ी कहाँ इस्तेमाल करेंगे?','पिछली बार क्या मुश्किल लगा था?','किसी खास दिन की तैयारी है या समय तय नहीं है?','रोज़ कितना समय देना चाहेंगे?'],
    Tamil:['இன்று எதைப் பற்றிப் பேசலாம்?','ஆங்கிலத்தை எங்கு பயன்படுத்துவீர்கள்?','கடைசியாக எது கடினமாக இருந்தது?','குறிப்பிட்ட தேதிக்குத் தயாராகிறீர்களா?','ஒரு நாளில் எவ்வளவு நேரம் பயிற்சி செய்ய விரும்புகிறீர்கள்?'],
    Telugu:['ఈ రోజు దేని గురించి మాట్లాడాలనుకుంటున్నారు?','మీరు ఇంగ్లీష్ ఎక్కడ ఉపయోగిస్తారు?','చివరిసారి ఏది కష్టంగా అనిపించింది?','ఏదైనా తేదీ కోసం సిద్ధమవుతున్నారా?','రోజుకు ఎంత సమయం సాధన చేయాలనుకుంటున్నారు?'],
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
export async function onboardingAnswer(user, profile, spoken, useModel) {
  const field=nextField(profile), p={...profile};
  const value=spoken.trim(), lang=user.comfort_language;
  let ack='', practice='', answer={};
  if (useModel && !skip.test(value) && safe(value)) {
    try {
      const {json}=await generateJSON({purpose:'call-onboarding',maxTokens:1600,temperature:0.25,
        system:`You are Kiki having a friendly first phone conversation. Respond in the learner's chosen language, English only if English. Return JSON {goal,situation,difficulty,timing,minutes,ack,practice,nextField,question}. Each of the first five fields must be null or an exact short quote from this learner turn: goal is what they want to do, situation is their work/studies or a concrete setting, difficulty is a self-described obstacle or strength, timing is a target date/no deadline, minutes is time available for daily practice. One answer can fill several fields. Never infer insecurity or a proficiency rating. A question is not a profile fact. ack is one short spoken acknowledgment of a specific detail, or a direct answer to their question, with no follow-up question. practice is one natural opening line for a role-play of the learner's real situation. Provide nextField and one conversational question for the first missing field in order goal, situation, difficulty, timing, minutes. Make this question flow from their actual answer, and avoid suggesting they lack confidence unless they said so. Don't request repetition or announce an exercise.`,
        messages:[{role:'user',text:JSON.stringify({known:p,question:onboardingPrompt(p,lang),language:lang,learner:value})}]});
      answer=json||{};
      for(const key of ['ack','practice']) {
        const t=answer[key]; if(typeof t!=='string'||t.length>260||!safe(t)) continue;
        if(key==='ack') ack=t; else practice=t;
      }
    } catch { /* The same questions and profile work offline. */ }
  }
  for(const k of fields) {
    const q=answer[k];
    if(typeof q==='string' && q.trim() && q.length<=240 && value.includes(q) && safe(q)) p[k]=q;
  }
  const dated=field==='timing' && /^(?:no|none|nope|not really|no date)[.! ]*$/i.test(value)
    ? {deadline_date:null,plan_length_days:7} : targetDate(value,Date.now());
  const mins=duration(value);
  if(dated && safe(value)) p.timing=dated.deadline_date || 'no deadline';
  if(mins && (field==='minutes'||/daily|each day|every day|a day/i.test(value))) p.minutes=String(mins)+' minutes';
  if(skip.test(value)) p[field]='skipped';
  else if(!useModel || !answer.ack) {
    if(!p[field] && safe(value) && !/[?？]$/.test(value) && !/^(?:hi|hello|yes|okay|thank you)[.! ]*$/i.test(value)
        && ['goal','situation','difficulty'].includes(field)) p[field]=value.slice(0,240);
  }
  const next=nextField(p);
  const tailored=typeof answer.question==='string' && answer.nextField===next && answer.question.length<=200 && safe(answer.question);
  const question=next && tailored ? answer.question : onboardingPrompt(p,lang);
  return {profile:p, next:nextField(p), dated, mins:duration(p.minutes||''), text:[ack, question || practice ||
    (p.goal && p.goal!=='skipped' ? 'Imagine we’re there now. What would you say first?' : 'What happened in your day today?')].filter(Boolean).join(' ')};
}
export function saveCallProfile(id,result) {
  const p=result.profile;
  db.prepare('UPDATE users SET call_profile=? WHERE id=?').run(JSON.stringify(p),id);
  if(p.goal && p.goal!=='skipped') db.prepare('UPDATE users SET goal=?,goal_text=?,goal_category=? WHERE id=?').run(p.goal,p.goal,keywordGoal(p.goal),id);
  if(result.dated) db.prepare('UPDATE users SET deadline_date=?,plan_length_days=? WHERE id=?').run(result.dated.deadline_date,result.dated.plan_length_days,id);
  if(result.mins) db.prepare('UPDATE users SET preferred_minutes=? WHERE id=?').run(result.mins,id);
  db.prepare('UPDATE plans SET json=NULL WHERE user_id=?').run(id);
}
