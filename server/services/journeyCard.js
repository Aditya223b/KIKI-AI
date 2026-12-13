// One immutable result per completed conversation, shared by the dashboard and delivery worker.
import { readFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';
import { db, messages } from '../db.js';
import { isSensitive } from './sensitive.js';

const themes = {
  job: ['Your dream job interview','You’re getting closer to acing that interview.', ['About you','Your role','Strengths','Teamwork','A challenge','Follow-up questions','Why hire you','Closing the interview']],
  career: ['Leading conversations at work','You’re speaking like the next team lead.', ['Introduce your role','Explain your work','Give a project update','Delegate a task','Give feedback','Lead a discussion']],
  personal: ['Express yourself effortlessly','You’re finding your voice, one conversation at a time.', ['Introduce yourself','Describe your day','Share an opinion','Explain a choice','Tell a story','Reflect on an experience']],
  travel: ['Navigate a new country confidently','The world is getting easier to navigate.', ['Introduce yourself','Ask for directions','Order a meal','Handle a change of plan']],
  study: ['Your first semester abroad','Your campus life in English is taking shape.', ['Meet a classmate','Ask a question in class','Discuss an assignment','Share an opinion','Join a study group','Give a presentation']],
  social: ['Feel at ease in any group','Every chat is getting a little easier.', ['Say hello','Ask a follow-up','Join a group chat','Keep a story going','Meet someone new']],
  business: ['Present with confidence','Your ideas are landing in the room.', ['Open a meeting','Explain an idea','Present a proposal','Handle questions','Agree next steps']],
};
const portraits = Object.fromEntries(Object.keys(themes).map(k=>[k,readFileSync(new URL('../assets/journey/'+k+'.png',import.meta.url)).toString('base64')]));
db.exec('CREATE TABLE IF NOT EXISTS journey_cards (call_id INTEGER PRIMARY KEY REFERENCES calls(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, snapshot TEXT NOT NULL); CREATE INDEX IF NOT EXISTS journey_owner ON journey_cards(user_id,call_id)');
db.exec('CREATE TABLE IF NOT EXISTS journey_goals (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, confirmed TEXT, pending TEXT)');
function selection(id) { return db.prepare('SELECT confirmed,pending FROM journey_goals WHERE user_id=?').get(id); }
export function proposeGoal(user, words) {
  const clean=safeText(words,100);
  if(!clean) return false;
  db.prepare('INSERT INTO journey_goals(user_id,pending) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET pending=excluded.pending').run(user.id,clean);
  return true;
}
export function goalCommand(user,text) {
  const cmd=text.match(/^(?:change my goal to|my new goal is) (.+)/i);
  if(cmd && proposeGoal(user,cmd[1])) return 'Got it. Make that your new practice goal? Reply “confirm goal” or “keep my goal”.';
  const pending=selection(user.id)?.pending;
  if(!pending) return null;
  if(/^keep my goal[.! ]*$/i.test(text)) {
    db.prepare('UPDATE journey_goals SET pending=NULL WHERE user_id=?').run(user.id);
    return 'Of course. We’ll keep your current goal.';
  }
  if(!/^confirm goal[.! ]*$/i.test(text)) return null;
  const theme=themeFor({...user,goal_text:pending,goal_category:null});
  const broad=({job:'job',career:'job',business:'job',study:'study',travel:'abroad'})[theme] || 'personal';
  const profile=JSON.parse(user.call_profile || '{}');
  db.prepare('UPDATE users SET goal=?,goal_text=?,goal_category=?,call_profile=?,moment_text=NULL WHERE id=?').run(pending,pending,broad,JSON.stringify({...profile,goal:pending}),user.id);
  db.prepare('UPDATE journey_goals SET confirmed=?,pending=NULL WHERE user_id=?').run(theme,user.id);
  db.prepare('UPDATE plans SET json=NULL WHERE user_id=?').run(user.id);
  return 'All set. We’ll practise for your new goal on our next call.';
}
export const pendingGoal=id=>selection(id)?.pending;
function themeFor(user) {
  const text=user.goal_text || '';
  for (const [key,re] of [['study',/university|campus|ielts|semester|college|study abroad/i],['job',/interview|hiring|recruit/i],['travel',/travel|airport|touris|trip|visa/i],['business',/client|business|pitch|presentat/i],['career',/promot|workplace|manager|team lead|at work/i],['social',/friend|social|shy|group chat/i]]) if(re.test(text)) return key;
  return ({job:'job',abroad:'travel',study:'study'})[user.goal_category] || 'personal';
}
const safeText = (s,max=90) => typeof s==='string' && s.trim() && !isSensitive(s) && !/[<>@]|https?:|\d{6,}/i.test(s) ? s.trim().slice(0,max) : '';
export function lastCard(id) {
  const row=db.prepare('SELECT snapshot FROM journey_cards WHERE user_id=? ORDER BY call_id DESC LIMIT 1').get(id);
  return row && JSON.parse(row.snapshot);
}
function evaluate(user,rows){
  const prior=lastCard(user.id);
  const theme=selection(user.id)?.confirmed || prior?.theme || themeFor(user), [finish,headline,steps]=themes[theme];
  const passed=new Set((prior?.passed || []).filter(t=>steps.includes(t)));
  const earned=[];
  let realWin='',phrase='',soft=false,analysed=false,fixed=false,attempted='';
  const patterns={...(prior?.patterns || {})};
  const starts=[...(prior?.starts || [])];
  let best=prior?.best || 0;
  for(let i=0;i<rows.length-1;i++){
    const turn=rows[i], coach=rows[i+1];
    if(turn.role!=='user' || coach.role!=='kiki' || turn.meta?.typed || coach.meta?.special) continue;
    const ms=turn.meta?.responseMs, span=turn.meta?.speechMs;
    const baseline=starts.length ? starts.reduce((a,b)=>a+b,0)/starts.length : null;
    if(Number.isFinite(ms)) starts.push(ms);
    if(Number.isFinite(span)) best=Math.max(best,span);
    for(const phrase of Object.keys(patterns)){
      patterns[phrase]=turn.text.toLowerCase().includes(phrase)?patterns[phrase]+1:0;
      if(patterns[phrase]===3) fixed=true;
    }
    for(const r of coach.meta?.recasts || []){
      const correction=safeText(r.natural_version,90).toLowerCase();
      if(correction) patterns[correction]=0;
    }
    const tag=coach.meta?.journey;
    if(!tag) continue;
    analysed=true;
    soft = tag.soft;
    if(tag.structure && steps.includes(tag.target)) attempted=tag.target;
    if(tag.realWin) realWin='Used English outside practice';
    phrase ||= safeText(tag.reused,40);
    const current=steps.find(s=>!passed.has(s));
    if(current && tag.target===current && tag.structure && turn.text.includes(tag.structure) && tag.clear && turn.text.trim().split(/\s+/).length>=4 && Number.isFinite(ms) && baseline!==null && ms<baseline){
      passed.add(current); earned.push(current);
    }
  }
  return {prior,theme,steps,passed,earned,headline,finish,starts,best,realWin,phrase,soft,analysed,attempted,fixed,patterns};
}
export function journeyTarget(user,callId) {
  const {steps,passed}=evaluate(user,callId?messages.listCall(callId,1000):[]);
  return steps.find(s=>!passed.has(s));
}
export function saveJourneyCard(user,call) {
  const existing=db.prepare('SELECT snapshot FROM journey_cards WHERE call_id=?').get(call.id);
  if(existing) return JSON.parse(existing.snapshot);
  const rows=messages.listCall(call.id,1000);
  if(!rows.some(r=>r.role==='user') || rows.some(r=>r.meta?.special==='crisis')) return null;
  const {prior,theme,steps,passed,earned,headline,finish,starts,best,realWin,phrase,soft,analysed,attempted,fixed,patterns}=evaluate(user,rows);
  const next=steps.find(s=>!passed.has(s));
  const today=new Date(Date.parse(call.ended_at)+19800000).toISOString().slice(0,10);
  const deadlineDay=today===user.deadline_date;
  const cadence=JSON.parse(user.call_profile||'{}').daysPerWeek;
  const daysLeft=Math.ceil((Date.parse(user.deadline_date)-Date.parse(today))/86400000);
  const remaining=Number.isInteger(cadence) && Number.isFinite(daysLeft) && daysLeft>0 ? Math.ceil(daysLeft*cadence/7) : null;
  const c={theme,steps,patterns:Object.fromEntries(Object.entries(patterns).slice(-10)),passed:[...passed],starts:starts.slice(-30),best,
    name:safeText(user.name,25),headline:!next?'You’re ready!':soft?'Showing up is how it starts.':headline,
    finish:safeText(user.moment_text,55)||finish,date:user.deadline_date, next:deadlineDay?'5-minute warm-up':next||'Warm up for your big day',
    win:!analysed?'':realWin || (phrase && 'Used “'+phrase+'” independently') || earned.at(-1) ||
      (prior && best>prior.best && best>=1000?'Spoke for '+Math.floor(best/1000)+' seconds in one turn':'') || (fixed?'Used a corrected pattern three times':attempted?'Practised: '+attempted:''),
    footer:deadlineDay?'Today’s the day':remaining===null?'':remaining+' planned chats to go',day:today};
  db.prepare('INSERT INTO journey_cards VALUES(?,?,?)').run(call.id,user.id,JSON.stringify(c));
  return c;
}
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function label(value,x,y,size,width,bold=false,color='#271f1a') {
  const lines=[''];
  for(const word of String(value||'').split(/\s+/)){
    if((lines.at(-1)+' '+word).trim().length>width && lines.at(-1)) lines.push('');
    lines[lines.length-1]=(lines.at(-1)+' '+word).trim();
  }
  return lines.map((s,i)=>'<text x="'+x+'" y="'+(y+i*size*1.15)+'" font-size="'+size+'" font-weight="'+(bold?'bold':'normal')+'" fill="'+color+'">'+esc(s)+'</text>').join('');
}
function goalIcon(theme){
  const paths={job:'M4 9h24v16H4z M11 9V5h10v4',career:'M5 25L25 5 M11 5h14v14',personal:'M16 3l3 9 10 4-10 3-3 10-3-10-10-3 10-4z',travel:'M3 17l25-12-9 23-4-9-12-2z',study:'M2 12l14-7 14 7-14 7z M7 16v7q9 7 18 0v-7',social:'M4 5h24v17H14l-7 6v-6H4z',business:'M3 5h26v17H3z M16 22v6 M10 29l6-4 6 4'};
  return '<g transform="translate(220 305)"><circle cx="16" cy="16" r="24" fill="#28221f"/><path d="'+paths[theme]+'" fill="none" stroke="white" stroke-width="2.5" stroke-linejoin="round"/></g>';
}
export function cardSvg(c){
  const count=c.passed.length,spots=[[150,890],[410,890],[670,890],[930,890],[930,620],[670,620],[410,620],[150,620]];
  const positions=c.steps.map((_,i)=>spots[Math.round(i*7/(c.steps.length-1))]);
  const ix=c.steps.findIndex(s=>!c.passed.includes(s)),[x,y]=ix<0?[150,408]:positions[ix];
  const segments=['M150 890', 'H410','H670','H930','C1040 890 1040 620 930 620','H670','H410','H150','C55 620 55 408 150 408'];
  const active=ix<0?8:Math.round(ix*7/(c.steps.length-1));
  return '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1080" height="1350" viewBox="0 0 1080 1350" font-family="Arial, DejaVu Sans, sans-serif"><rect width="1080" height="1350" fill="#faf3e9"/>'+
    label([c.name,count+' of '+c.steps.length+' milestones'].filter(Boolean).join(' · '),65,82,30,55,true,'#a93624')+label(c.headline,65,160,51,32,true)+
    '<path d="'+segments.join(' ')+'" fill="none" stroke="#e8dbca" stroke-width="23"/><path d="'+segments.slice(0,active+1).join(' ')+'" fill="none" stroke="#219c58" stroke-width="23"/>'+
    '<path d="M150 411 V310" stroke="#33261c" stroke-width="7"/><path d="M154 310 l75 21 -75 22z" fill="#ec614c"/>'+
    goalIcon(c.theme)+label('FINISH LINE',285,330,22,30,true,'#ae422a')+label(c.finish+(c.date?' · '+c.date:''),285,375,31,42,true)+
    positions.map(([cx,cy],i)=>'<circle cx="'+cx+'" cy="'+cy+'" r="21" fill="'+(c.passed.includes(c.steps[i])?'#219c58':'#faf3e9')+'" stroke="#beaa92" stroke-width="5"/>').join('')+
    '<defs><clipPath id="face"><circle cx="'+x+'" cy="'+y+'" r="71"/></clipPath></defs><image x="'+(x-74)+'" y="'+(y-74)+'" width="148" height="148" clip-path="url(#face)" xlink:href="data:image/png;base64,'+portraits[c.theme]+'"/><circle cx="'+x+'" cy="'+y+'" r="73" fill="none" stroke="#e95843" stroke-width="7"/>'+
    label('You’re here!',x-70,y+112,27,20,true,'#9d3426')+
    (c.win?label('UNLOCKED TODAY',65,1080,24,30,true,'#237049')+label(c.win,65,1130,33,24,true):'')+
    label('NEXT STOP',c.win?551:65,1080,24,30,true)+label(c.next,c.win?551:65,1130,33,24,true)+
    label(c.footer,65,1285,29,36)+label('Kiki',890,1285,40,15,true)+'</svg>';
}
export const cardPng=c=>new Resvg(cardSvg(c)).render().asPng();
