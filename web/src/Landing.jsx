import React, { useEffect, useState } from 'react';
import './landing.css';

async function signup(path, body) {
  const r = await fetch('/signup/'+path, body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {});
  if (!r.ok) {
    const problem = await r.json().catch(()=>({}));
    throw Error(problem.error || 'Something went wrong. Please try again.');
  }
  return r.status === 204 ? null : r.json();
}

export default function Landing() {
  const [phone,setPhone] = useState('+91 ');
  const [code,setCode] = useState('');
  const [adult,setAdult] = useState(false);
  const [consent,setConsent] = useState(false);
  const [challenge,setChallenge] = useState('');
  const [signed,setSigned] = useState(false);
  const [chatUrl,setChatUrl] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  useEffect(()=>{signup('session').then(s=>{setChatUrl(s.chatUrl); setSigned(s.signedIn);}).catch(()=>{});},[]);
  async function submit(event) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      if (challenge) {const result=await signup('verify',{challenge,code}); setChatUrl(result.chatUrl); setSigned(true);}
      else {const result=await signup('start',{phone,consent,adult,src:new URLSearchParams(location.search).get('code') || new URLSearchParams(location.search).get('src')}); setChallenge(result.challenge);}
    } catch (e) {setError(e.message);} finally {setBusy(false);}
  }
  return <main className="join">
    <header><span className="kiki-mark" aria-hidden="true">k</span> Kiki</header>
    <div className="join-grid"><section>
      <h1>Find your voice.<br/><em>One note at a time.</em></h1>
      <p className="join-lead">Meet Kiki on WhatsApp. Choose a time to meet, then join your first five-minute conversation in your browser.</p>
      <div className="join-wave" aria-hidden="true">{Array.from({length:43},(_,i)=><i key={i} style={{height:(10+Math.abs(Math.sin(i*.61)*Math.cos(i*.15))*56)+'px'}}/>)}</div>
    </section><section className="join-card">
      {signed ? <div role="status"><h2>Thank you!</h2><p>Open your chat with Kiki and reply to her greeting with a voice note.</p>{chatUrl && <a className="join-chat" href={chatUrl}>Open Kiki on WhatsApp</a>}</div> :
        <form onSubmit={submit}><h2>{challenge?'Check WhatsApp':'Start practising'}</h2>
        <p>{challenge?`Enter the six-digit code sent to ${phone}. It’s valid for ten minutes.`:`Sign in with your WhatsApp number. Kiki will send a six-digit code to that number on WhatsApp. Kiki will welcome new learners with a WhatsApp voice note.`}</p>
        {challenge?<label>Verification code<input autoFocus autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={e=>setCode(e.target.value)}/></label>:
        <><label>WhatsApp number<input autoComplete="tel" type="tel" required placeholder="+91 98765 43210" value={phone} onChange={e=>setPhone(e.target.value)}/></label>
        <label className="consent"><input type="checkbox" required checked={adult} onChange={e=>setAdult(e.target.checked)}/> <span>I am 18 years of age or older.</span></label>
        <label className="consent"><input type="checkbox" required checked={consent} onChange={e=>setConsent(e.target.checked)}/> <span>I agree to receive Kiki’s login code and onboarding voice notes. Kiki saves conversation transcripts to personalise my practice.</span></label></>}
        <button className="join-action" disabled={busy}>{busy?'Please wait…':challenge?'Verify and sign in':'Send my code'}</button>
        {challenge && <button type="button" className="join-link" onClick={()=>{setChallenge('');setCode('');setError('');}}>Change number or request another code</button>}
        </form>}
      {error && <p role="alert" className="join-error">{error}</p>}
    </section></div>
  </main>;
}
