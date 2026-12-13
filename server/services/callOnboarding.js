import { warmFirstClip } from './callAudioWarmup.js';
// The WhatsApp handoff opens a call. The conversation fills the profile independently.
import { firstCallVoice, casualFollowup } from './firstCallVoice.js';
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
  return questionFor(nextField(profile),lang);
}
function questionFor(field,lang) {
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
export async function onboardingAnswer(user, profile, spoken, useModel, history=[], generate=generateJSON, pendingField=null) {
  const field=nextField(profile), p={...profile};
  const value=spoken.trim(), lang=user.comfort_language;
  let answer={};
  const lastLine=history.filter(m=>m.role==='kiki').at(-1)?.text || '';
  const asked=fields.includes(pendingField) ? pendingField :
    fields.find(k=>lastLine.includes(questionFor(k,lang))) ||
    (/milestone|deadline|by when|when.*ready/i.test(lastLine) ? 'timing' : null);
  const clarification=/^(?:wait[, ]+)?(?:what (?:does|do you mean|is a)|why (?:are|do) you|can you (?:explain|repeat)|could you (?:explain|repeat))/i.test(value);
  const direct=asked && value && !clarification && !/\b(?:rather talk about|change the subject|switch (?:to|topics))\b/i.test(value) && safe(value);
  const directSchedule=direct && ['timing','cadence'].includes(asked) && !/\b(?:travel|vacation|holiday)\b/i.test(value);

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
  const simpleAnswer=(field==='timing' && /^(no|none|nope|not really)[.! ]*$/i.test(value)) || simple && (field==='timing'||field==='cadence'||(!targetDate(value,Date.now()) && !daysPerWeek(value))) && (field==='cadence' ? daysPerWeek(value)>0 : patterns[field]?.test(value));
  if (useModel && !directSchedule && !(simpleAnswer && ['timing','cadence'].includes(field)) && !skip.test(value) && safe(value)) {
    try {
      const {json}=await generate({purpose:'call-onboarding',onReply:warmFirstClip,maxTokens:420,temperature:0.45,
        system:firstCallVoice + ` Respond in the chosen language. Return a JSON object with reply first (your entire spoken turn), followed by any explicitly supplied profile fields: situation (work, studies or daily life), goal (what English would help with), timing (deadline), cadence (days per week), difficulty (self-described), minutes (daily practice). Include only exact short quotes from the current learner turn. Omit unrelated fields. A holiday date is not an English deadline. The suggested question is optional. Return asks as situation, goal, timing, or cadence only if your reply actually asks for that detail; otherwise null. Do not ask again for information the learner just gave. If the learner independently explains a reason or narrates an event in English, evidence may contain one exact excerpt demonstrating it; omit it for an echo, question or isolated phrase.`,
        messages:[{role:'user',text:JSON.stringify({known:p,recentConversation:history,question:onboardingPrompt(p,lang),language:lang,learner:value})}]});
      answer=json||{};
    } catch { /* The same questions and profile work offline. */ }
  }
  for(const k of [...fields,'difficulty','minutes']) {
    const q=answer[k];
    if(typeof q==='string' && q.trim() && q.length<=240 && value.includes(q) && safe(q)) p[k]=q;
  }
  if(direct && !p[asked])
    p[asked]=value.slice(0,240);
  const dated=(asked || field)==='timing' && /^(?:no|none|nope|not really|no date)[.! ]*$/i.test(value)
    ? {deadline_date:null,plan_length_days:7} : targetDate(value,Date.now());
  const mins=duration(value);
  if((asked || field)==='timing' && dated && (p.timing || simpleAnswer || /deadline|milestone|interview|exam/i.test(value)) && safe(value)) p.timing=direct && asked==='timing' ? value.slice(0,240) : dated.deadline_date || 'no deadline';
  if(mins && (field==='minutes'||/daily|each day|every day|a day/i.test(value))) p.minutes=String(mins)+' minutes';
  if(skip.test(value)) p[asked || field]='skipped';
  else if(!useModel || !Object.keys(answer).length) {
    if(!p[field] && safe(value) && !/[?？]$/.test(value) && !/^(?:hi|hello|yes|okay|thank you)[.! ]*$/i.test(value)
        && (simpleAnswer || (field==='goal' && /interview|english|exam/i.test(value)) || (field==='timing' && dated && /deadline|milestone|interview|exam/i.test(value)))) p[field]=value.slice(0,240);
  }
  if(field==='cadence' && !p.cadence && daysPerWeek(value)) p.cadence=value.slice(0,120);
  if(p.cadence) p.daysPerWeek=daysPerWeek(p.cadence);
  const next=nextField(p);
  const repeatsAnsweredField=fields.includes(answer.asks) && Boolean(p[answer.asks]);
  const reply = !repeatsAnsweredField && typeof answer.reply==='string' && answer.reply.trim().length<=320 && safe(answer.reply) && answer.reply.trim();
  const topical = lang==='English' && !simpleAnswer && casualFollowup(value,history);
  const evidence = !/[?？]$/.test(value) && typeof answer.evidence==='string' && answer.evidence.length>=8 && value.includes(answer.evidence)
    && safe(answer.evidence) && !history.some(m=>m.role==='kiki' && m.text.toLowerCase().includes(answer.evidence.toLowerCase())) ? answer.evidence : null;
  const text=reply || topical || onboardingPrompt(p,lang) || 'What happened in your day today?';
  const asks=reply ? (fields.includes(answer.asks) ? answer.asks : null) : topical ? null : next;
  return {profile:p,next,evidence,asks,dated:p.timing && ((asked || field)==='timing' || answer.timing) ? dated : null,mins:duration(p.minutes||''),text};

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
