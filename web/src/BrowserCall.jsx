import { signInFromLink, expiredLink } from './waLink.js';
import React, { useEffect, useState } from 'react';
import CallScreen from './screens/CallScreen.jsx';
import { setNaturalVoiceAvailable } from './voice/player.js';
import './mentor.css';

// A single exchange also handles React StrictMode's double mount.
let exchange;
function openInvitation() {
  if (new URLSearchParams(location.search).has('wa')) {
    exchange=signInFromLink().catch(()=>{throw Error(expiredLink);});
    return exchange;
  }
  const key=new URLSearchParams(location.hash.slice(1)).get('join');
  if (!key) return exchange || Promise.resolve();
  history.replaceState(null,'',location.pathname);
  exchange=fetch('/signup/join',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key})})
    .then(async r=>{if(!r.ok) throw Error((await r.json()).error);});
  return exchange;
}
export default function BrowserCall() {
  const [sarvam,setSarvam]=useState(false);
  const [state,setState]=useState(null),[error,setError]=useState(''),[calling,setCalling]=useState(false),[ended,setEnded]=useState(false);
  async function load(){
    try {
      await openInvitation();
      const response=await fetch('/mentor-api/session');
      if(!response.ok) throw Error('Could not connect. Try again.');
      const profile=await response.json();
      if(profile.step!==6) throw Error('Open WhatsApp and ask Kiki for a fresh practice link.');

      const status=await fetch('/mentor-api/status');
      if(status.ok){const s=await status.json();setSarvam(Boolean(s.sarvamKeySet));setNaturalVoiceAvailable(Boolean(s.tts && s.tts!=='browser'));}
      setState(profile);
    } catch(e){setError(e.message);}
  }
  useEffect(()=>{load();},[]);
  if(calling)return <div className="fixed inset-0"><CallScreen sarvam={sarvam} user={state.user} onEnded={()=>{setCalling(false);setEnded(true);load();}}/></div>;
  return <main className="mentor"><header><strong>Kiki.</strong></header><article><h1>{ended?'Practice complete':'Your English practice call'}</h1>
    {error?<p role="alert">{error}</p>:!state?<p>Opening your call…</p>:ended?<><p>Come back to WhatsApp for your recap.</p>{state.progress && <a href={state.progress.planUrl}>View your plan</a>}</>:state.allowance?.reason?<p>Your practice allowance is used up for now. {state.progress && <a href={state.progress.planUrl}>View your plan</a>}</p>:
    <><p>Allow microphone access when prompted.</p><button className="mentor-primary" onClick={()=>setCalling(true)}>Start practice call</button></>}
  </article></main>;
}
