import React,{useEffect,useRef,useState} from 'react';
import {browserSttSupported,createHoldRecognizer} from './voice/browserStt.js';
import {setNaturalVoiceAvailable} from './voice/player.js';
import {ProgressCard,Allowance} from './PersonalPlan.jsx';
import CallScreen from './screens/CallScreen.jsx';
import copy from './mentorQuestions.json';
import {sayFor,startLine} from './mentorI18n.js';
import {signInFromLink,expiredLink} from './waLink.js';
import './mentor.css';

const languages=['Hindi','English','Tamil','Telugu','Other'];
const languageLabels=['हिंदी','English','தமிழ்','తెలుగు','Other'];
const goals=['job','personal','study','abroad'];

async function request(route,body){
  const r=await fetch('/mentor-api/'+route,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const data=await r.json().catch(()=>({}));
  if(!r.ok && r.status!==409) throw Object.assign(Error(),{data,status:r.status});
  return data;
}
export default function Mentor(){
  const [state,setState]=useState(null),[adult,setAdult]=useState(false),[text,setText]=useState(''),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[date,setDate]=useState(''),[time,setTime]=useState(''),[mins,setMins]=useState(null);
  const [mic,setMic]=useState(false),[spoken,setSpoken]=useState(false),[calling,setCalling]=useState(false),[later,setLater]=useState(false);
  const questionAudio=useRef(null);
  const [reading,setReading]=useState(false);
  // Optional intro clip: shown only once it loads, silently skipped if the file is missing.
  const [intro,setIntro]=useState('loading');
  const recorder=useRef(null),lock=useRef(false);
  async function load(){
    try{const linked=await signInFromLink();setState(linked||await request('session'));setError('');}
    catch(e){if(e.linkExpired){setError(expiredLink);try{setState(await request('session'));}catch{}}else setError('Couldn’t connect. Tap to retry.');}
  }
  useEffect(()=>{load();return()=>{recorder.current?.abort();questionAudio.current?.pause();};},[]);
  const step=state?.step||1, user=state?.user,lang=user?.comfort_language;
  const say=sayFor(lang);
  const q=step===1?copy[0].join(' / '):step<=5?say(...copy[step-1]):state?.returningCaller?say('Ready for your next call?', 'अगली कॉल के लिए तैयार हैं?'):say('Shall we start a five-minute call?', 'क्या अभी पाँच मिनट की कॉल शुरू करें?');
  // Tamil and Telugu learners hear the English recording that follows their own text.
  const clipLanguage=step===1?'both':lang==='Hindi'?'hi':lang==='English'||startLine[lang]?'en':'both';
  function stopReading(){
    const audio=questionAudio.current;
    if(audio){audio.pause();audio.currentTime=0;}
    setReading(false);
  }
  async function read(){
    const audio=questionAudio.current;
    if(!audio) return;
    if(!audio.paused){stopReading();return;}
    setError('');
    try{await audio.play();}
    catch(e){if(e.name!=='AbortError' && questionAudio.current===audio) setError(say('Audio could not play. Tap to retry.','आवाज़ नहीं चल पाई। फिर से कोशिश करें।'));}
  }
  // A picked date (question 3) or time and duration (question 4) is submitted by Continue.
  const ready=step===3&&date?{text:date,voice:false}:step===4&&time&&mins?{time,minutes:mins,text:time+' · '+mins+' min',voice:false}:null;
  const invalid=say('Check your answer or choose one of the options.','उत्तर जाँचें या नीचे कोई विकल्प चुनें।');
  async function answer(fields){
    if(lock.current)return;
    if(!state?.step && !adult){setError('Please confirm you’re 18 or older. / कृपया 18+ की पुष्टि करें।');return;}
    lock.current=true;setBusy(true);setError('');stopReading();recorder.current?.abort();recorder.current=null;setMic(false);
    try {
      if(!state?.step) await request('begin',{adult,src:new URLSearchParams(location.search).get('src')});
      const next=await request('answer',{step,voice:spoken,...fields});
      setState(next);setText('');setSpoken(false);
    } catch(e){setError(e.data?.error|| (e.status===422?invalid:say('Connection interrupted. Try again.','कनेक्शन टूट गया। फिर कोशिश करें।')));}
    finally{lock.current=false;setBusy(false);}
  }
  async function toggleMic(){
    if(mic){const active=recorder.current;setMic(false); const result=await active.stop();if(recorder.current!==active)return;
      recorder.current=null;setText(result.text);setSpoken(true);if(!result.text)setError(say('Try again, type, or choose an option.','फिर बोलें, लिखें या विकल्प चुनें।'));return;}
    try{stopReading();setError('');const rec=createHoldRecognizer({lang:({Hindi:'hi-IN',Tamil:'ta-IN',Telugu:'te-IN'})[lang]||'en-IN',onInterim:setText});
      recorder.current=rec;rec.start();setMic(true);
    }catch{setError(invalid);setMic(false);}
  }
  useEffect(()=>{
    if(state?.allowance?.reason!=='daily_cap') return;
    const timer=setTimeout(load,Math.max(50,state.allowance.resetAt-Date.now()+100));
    return ()=>clearTimeout(timer);
  },[state?.allowance?.reason,state?.allowance?.resetAt]);
  async function startCall(){
    stopReading();
    try{const status=await request('status');setNaturalVoiceAvailable(status.tts && status.tts!=='browser');}catch{setNaturalVoiceAvailable(false);}
    setCalling(true);
  }
  if(calling)return <div className="fixed inset-0"><CallScreen user={user} onEnded={()=>{setCalling(false);setLater(true);load();}}/></div>;
  const choice=(label,fields)=> <button key={label} type="button" disabled={busy} onClick={()=>answer({text:label,...fields,voice:false})}>{label}</button>;
  return <main className="mentor"><header><strong>Kiki<span>.</span></strong><span>{say('Speaking practice','बोलने का अभ्यास')}</span></header><article>
    {!state?<><h1>Kiki</h1><button onClick={load}>{error||'Loading…'}</button></>:
    <><div className="mentor-track" aria-label={step+'/5'}>{copy.map((_,i)=><i key={i} className={i<step?'filled':''}/>)}</div>
    {step===1 && !state.step && intro!=='failed' && <video className="mentor-intro" hidden={intro!=='ready'} src="/kiki-intro.mp4" controls playsInline preload="metadata"
      onLoadedMetadata={()=>setIntro('ready')} onError={()=>setIntro('failed')} aria-label="Meet Kiki (intro video)"/>}
    <small>{step<=5?say('Question '+step+' of 5','सवाल '+step+' / 5'):say('Ready to practise','अभ्यास के लिए तैयार')}</small><h1>{q}</h1>
    {step<=5 && <>
      <audio key={step+'-'+clipLanguage} ref={questionAudio} preload="none" src={'/mentor-voice/'+step+'-'+clipLanguage+'.m4a'}
        onPlay={()=>setReading(true)} onPause={()=>setReading(false)} onEnded={()=>setReading(false)}/>
      <button className="listen" disabled={mic||busy} onClick={read}>{reading?say('■ Stop audio','■ रोकें'):say('▶ Hear question','▶ सवाल सुनें')}</button>
    </>}
    {step===1 && <label className="mentor-age"><input type="checkbox" checked={adult||!!state.step} onChange={e=>setAdult(e.target.checked)}/> I’m 18 or older. Kiki is my AI practice companion. / मैं 18 साल या उससे अधिक उम्र का हूँ।</label>}
    {step<=5?<><div className="mentor-options">
    {step===1 && languages.map((v,i)=>choice(languageLabels[i],{text:v}))}
    {step===2 && goals.map((v,i)=>choice(say(['Job or interview','Family, business or confidence','Studies or IELTS','Moving abroad'][i],['नौकरी या इंटरव्यू','परिवार, व्यापार या आत्मविश्वास','पढ़ाई या IELTS','विदेश जाना'][i]),{choice:v}))}
    {step===3 && <><label>{say('My deadline','मेरी तारीख़')}<input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label>
    {user?.goal_text && /next week|अगले हफ्ते|अगले सप्ताह|tomorrow|कल|\d+\s*(?:days?|दिन)/i.test(user.goal_text) && choice(say('Use the deadline I mentioned','पहले बताई समय सीमा चुनें'),{text:user.goal_text})}
    <p>{say('No deadline? Pick a practice period.','कोई तारीख़ तय नहीं? अभ्यास की अवधि चुनें।')}</p>{[7,15,21,30].map(n=>choice(say(n+' days',n+' दिन'),{noDeadline:true,days:n}))}</>}
    {step===4 && <><label>{say('Practice time','अभ्यास का समय')}<input type="time" value={time} onChange={e=>setTime(e.target.value)}/></label>
    {['08:00','19:00','21:00'].map(v=><button aria-pressed={time===v} key={v} onClick={()=>setTime(v)}>{v}</button>)}<p>{say('Duration','अवधि')}</p>
    {[5,10,15].map(v=><button aria-pressed={mins===v} key={v} onClick={()=>setMins(v)}>{say(v+' minutes',v+' मिनट')}</button>)}
</>}
    {step===5 && choice(say('Skip for now','अभी छोड़ें'),{skip:true,text:''})}</div>
    <form onSubmit={e=>{e.preventDefault();if(text.trim())answer({text});else if(ready)answer(ready);}}>
    <label htmlFor="mentor-answer">{say('Your own words','अपने शब्दों में')}</label><input id="mentor-answer" maxLength={1500} value={text} onChange={e=>{setText(e.target.value);setSpoken(false);}}/>
    <div>{browserSttSupported&&<button type="button" disabled={busy} onClick={toggleMic}>{mic?say('Finish recording','रिकॉर्डिंग समाप्त करें'):say('Record answer','बोलकर जवाब दें')}</button>}
    <button className="mentor-primary" disabled={busy||mic||!(text.trim()||ready)}>{busy?say('Saving…','सहेज रहे हैं…'):say('Continue','आगे बढ़ें')}</button></div></form></>:
    <><Allowance bank={state.allowance} say={say}/>{state.progress && <ProgressCard card={state.progress} say={say}/>}{!state.returningCaller && <p>{say('Your plan will be ready after your first call.','पहली कॉल के बाद आपकी योजना तैयार होगी।')}</p>}
    <p>{lang==='Hindi'?'हम हिंदी से शुरू करेंगे।':lang==='English'?'We’ll start in English.':startLine[lang]||'शुरुआत हिंदी और अंग्रेज़ी में होगी। / We’ll start in Hindi and English.'}</p>
    <button className="mentor-primary" disabled={Boolean(state.allowance?.reason)} onClick={startCall}>{state.returningCaller?say('Start practice','अभ्यास शुरू करें'):say('Start my 5-minute call','मेरी 5 मिनट की कॉल शुरू करें')}</button>
    {later?<p>{say('Your answers are saved on this browser.','आपके जवाब सहेज लिए गए हैं।')}</p>:<button onClick={()=>setLater(true)}>{say('Later','बाद में')}</button>}</>}
    {error&&<p role="alert">{error}</p>}</>}</article></main>;
}
