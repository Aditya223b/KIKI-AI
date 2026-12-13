// Live voice call with echo-cancelled microphone capture and interruptible replies.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import './call.css';
import LanguageDial from '../components/LanguageDial.jsx';
import * as player from '../voice/player.js';
import { browserSttSupported } from '../voice/browserStt.js';
import { isAndroid, openMic } from '../voice/recorder.js';
import { listenDuringReply } from '../voice/bargeIn.js';
import { listenForTurn } from '../voice/turn.js';
import { transcribeTurn } from '../voice/serverStt.js';
import { localize } from '../mentorI18n.js';

const LANG_LABEL = { 'hi-IN': 'हिंदी', 'en-IN': 'English', 'ta-IN': 'தமிழ்', 'kn-IN': 'ಕನ್ನಡ' };
const TIME_UP_LINE = "Time's up for today! Let’s talk again soon. Bye!";
const SILENCE_PROMPT_MS = 6000; // plan: no speech for 6 s → "take your time"; 12 s → easier question
const SPEECH_PAUSE_MS = 1400;

// Kiki's fixed lines on the call, in the mix each pair uses.
const CALL_LINES = {
  Hindi: { takeYourTime: 'Koi baat nahi, take your time.' },
  Tamil: { takeYourTime: 'Paravaillai, aaram se sollunga.' },
  English: { takeYourTime: 'No rush, take your time.' },
};
const EASY_QUESTION = {
  'hi-en': 'Did you have chai today?',
  'ta-hi': 'Aaj chai piya? Haan ya na?',
  'hi-kn': 'Coffee kudidra? Haudu or illa?',
  'en-hi': 'Aaj chai pi? Did you have chai today?',
};

// Browser recognition can only listen for one language at a time. At a low dial people mostly
// speak their own language (a Hindi speaker at 20% English talks Hindi with a few English words),
// so listen in the mother tongue; once Kiki speaks mostly the new language, listen in that.
// Hindi recognition still writes English words (in Devanagari), and Kiki understands both.
export function listenLangs(user) {
  // Learning Hindi: always Hindi recognition (it also catches English words, so mixed speech works).
  const first = user.targetCode === 'hi-IN' ? 'hi-IN' : (user.dial ?? 20) <= 40 ? user.motherCode : user.targetCode;
  const preferred=user.mentor_step===6 && user.comfort_language==='English' ? 'en-IN' : first;
  return [...new Set([preferred, user.motherCode, user.targetCode].filter(Boolean))];
}

const LANG_NAMES = { 'hi-IN': 'Hindi', 'en-IN': 'English', 'ta-IN': 'Tamil', 'kn-IN': 'Kannada' };

function clock(sec) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

// Underline the natural versions Kiki recast, softly.
function Highlighted({ text, recasts }) {
  const phrases = (recasts || []).map((r) => r.natural_version).filter((p) => p && p.length > 1);
  if (!phrases.length) return text;
  const lower = text.toLowerCase();
  const parts = [];
  let i = 0;
  while (i < text.length) {
    let hit = null;
    for (const p of phrases) {
      const at = lower.indexOf(p.toLowerCase(), i);
      if (at !== -1 && (!hit || at < hit.at)) hit = { at, len: p.length };
    }
    if (!hit) {
      parts.push(text.slice(i));
      break;
    }
    if (hit.at > i) parts.push(text.slice(i, hit.at));
    parts.push(
      <span key={hit.at} className="underline decoration-wa-green decoration-2 underline-offset-4">
        {text.slice(hit.at, hit.at + hit.len)}
      </span>,
    );
    i = hit.at + hit.len;
  }
  return parts;
}

const Icon = {
  mic: (
    <path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z" />
  ),
  micOff: (
    <path d="M19 11h-2a5 5 0 0 1-.4 1.97l1.5 1.5A6.96 6.96 0 0 0 19 11ZM15 11V5a3 3 0 0 0-5.94-.6L15 10.34V11ZM4.27 3 3 4.27l6 6V11a3 3 0 0 0 4.5 2.6l1.65 1.65A5 5 0 0 1 7 11H5a7 7 0 0 0 6 6.92V21h2v-3.08a6.9 6.9 0 0 0 3.6-1.47L19.73 21 21 19.73 4.27 3Z" />
  ),
  cc: (
    <path d="M19 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2Zm-8 7H9.5v-.5h-2v3h2V13H11v1a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1Zm7 0h-1.5v-.5h-2v3h2V13H18v1a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1Z" />
  ),
  end: (
    <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85a1 1 0 0 1-1.41-.01L.29 13.08a1 1 0 0 1 0-1.41C3.34 8.77 7.46 7 12 7s8.66 1.77 11.71 4.67a1 1 0 0 1 0 1.41l-2.48 2.48a1 1 0 0 1-1.41.01 11.3 11.3 0 0 0-2.67-1.85 1 1 0 0 1-.56-.9v-3.1A15 15 0 0 0 12 9Z" />
  ),
};

function RoundButton({ label, onClick, active, danger, children, disabled }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      className={
        'flex h-14 w-14 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-40 ' +
        (danger ? 'bg-[#F15C6D] text-white' : active ? 'bg-white text-wa-header' : 'bg-white/15 text-white')
      }
    >
      <svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}

export default function CallScreen({ user, onEnded, sarvam=false }) {
  const mentor = user.mentor_step === 6;
  const [typedReply,setTypedReply] = useState('');
  const typedTurn = useRef(null);
  const typedInput = useRef(null);
  const warnedRef = useRef(false);
  const [phase, setPhase] = useState('connecting'); // connecting | kiki | listening | thinking | muted | ending | error
  const [captions, setCaptions] = useState([]);
  const [captionsOn, setCaptionsOn] = useState(true);
  const [muted, setMuted] = useState(false);
  const [level, setLevel] = useState(0);
  const [interim, setInterim] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [dial, setDial] = useState(user.dial ?? 20);
  const [connectionFailed,setConnectionFailed]=useState(false);
  const [error, setError] = useState(null);
  const [suggestion, setSuggestion] = useState(null);
  const [demoMode, setDemoMode] = useState(false);
  const [unlockToast, setUnlockToast] = useState(null);
  const toastTimer = useRef(null);
  const showUnlocked = (list) => {
    if (!list?.length) return;
    setUnlockToast(list.length === 1 ? `New word unlocked: ${list[0]}` : `New words unlocked: ${list.join(', ')}`);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setUnlockToast(null), 3500);
  };
  const langs = listenLangs(user);
  const lines = { ...(CALL_LINES[user.comfort_language || user.mother_tongue] || CALL_LINES.English), easyQuestion: EASY_QUESTION[user.pair] || EASY_QUESTION['hi-en'] };
  const [helpline, setHelpline] = useState(null);
  const [lang, setLang] = useState(langs[0]);

  const confirmTyping = useRef(null);
  const runToken = useRef(null); // only the current run of the call loop may act
  const callRef = useRef(null); // { callId, maxCallSeconds, silenceEndMs, startedAtMs }
  const micRef = useRef(null);
  const listenerRef = useRef(null);
  const mutedRef = useRef(false);
  const langRef = useRef(lang);
  const unmuteRef = useRef(null);
  const timeUpRef = useRef(false);
  const endingRef = useRef(false);
  const captionsEnd = useRef(null);

  const addCaption = (c) => setCaptions((list) => [...list.slice(-30), c]);

  const endCall = useCallback(
    async (reason = 'user') => {
      if (endingRef.current) return;
      endingRef.current = true;
      runToken.current = null;
      setPhase('ending');
      confirmTyping.current?.();
      listenerRef.current?.abort();
      player.stop();
      micRef.current?.close();
      micRef.current = null;
      unmuteRef.current?.();
      let result = { messages: [], durationSec: elapsed };
      if (callRef.current) {
        try {
          result = await api.callEnd(user.id, callRef.current.callId);
        } catch {
          /* the server will close it on the next call */
        }
      }
      onEnded?.({ ...result, reason });
    },
    [user.id, onEnded, elapsed],
  );
  const endRef = useRef(endCall);
  endRef.current = endCall;

  const kikiSays = async (msg) => {
    setPhase('kiki');
    await player.speak({ id: `call-${msg.id}`, text: msg.text });
  };

  // ---- The call loop ----
  useEffect(() => {
    const token = {};
    runToken.current = token;
    const live = () => runToken.current === token;
    const run = async () => {
      const canUpload=sarvam && typeof MediaRecorder!=='undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
      let serverVoice=canUpload && !browserSttSupported;
      let recognitionFailed=false;
      let voiceAvailable = serverVoice || browserSttSupported;
      if (!voiceAvailable && !mentor) {
        setError('Live calls need Google Chrome for now (the browser’s speech recognition).');
        setPhase('error');
        return;
      }
      // Open the mic for the level meter + silence detection (not on Android: there the
      // browser's recognition needs the mic to itself).
      let mic = null;
      if (mentor && voiceAvailable && !navigator.mediaDevices?.getUserMedia) voiceAvailable=false;
      if (mentor && isAndroid && voiceAvailable && !serverVoice) {
        try {
          const probe=await navigator.mediaDevices.getUserMedia({audio:true});
          probe.getTracks().forEach(track=>track.stop());
        } catch { voiceAvailable=false; }
      }
      if ((!isAndroid || serverVoice) && (!mentor || voiceAvailable) && navigator.mediaDevices?.getUserMedia) {
        try {
          mic = await openMic();
        } catch (e) {
          if (mentor) voiceAvailable = false;
          else if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') {
            if (!live()) return;
            setError('Microphone blocked. Allow mic access for this site (icon left of the address bar), then call again.');
            setPhase('error');
            return;
          }
          mic = null; // carry on with recognition only
        }
      }
      if (!live()) return mic?.close();
      micRef.current = mic;

      if(mentor && !voiceAvailable) {
        setPhase('confirmTyping');
        await new Promise(resolve=>{confirmTyping.current=resolve;});
        confirmTyping.current=null;
        if(!live()) return;
        setPhase('connecting');
      }
      let start;
      try {
        start = await api.callStart(user.id);
      } catch (e) {
        if(mentor && e.status===409) return endRef.current('allowance');
        setError('Couldn’t connect the call. Check that the server is running.');
        setPhase('error');
        return;
      }
      if (!live()) return;
      callRef.current = { ...start, startedAtMs: Date.now() - (start.elapsedMs || 0) };
      setDial(start.dial);
      setDemoMode(Boolean(start.demoMode));
      setSuggestion(start.suggestion || null);
      addCaption({ id: start.kiki.id, role: 'kiki', text: start.kiki.text, recasts: [] });
      let version = start.exerciseVersion;
      const setExerciseLang = stage => {
        if (!mentor) return;
        langRef.current = ['say','swap'].includes(stage) ? 'en-IN' : langs[0];
        setLang(langRef.current);
      };
      setExerciseLang(start.stage);
      let pendingSpeech=null;
      let speechEnded=null;
      function speechParts(text){
        const split=text.match(/^(.{8,}?[.!?।])\s+([\s\S]+)$/);
        return split && text.length>90 ? split.slice(1) : [text];
      }
      async function speakReply(msg,interruptible){
        setPhase('kiki');
        let listening=null;
        // Android recognition needs exclusive microphone access during learner turns.
        if(isAndroid && !serverVoice && canUpload && voiceAvailable && interruptible && !micRef.current){
          try {
            const monitor=await openMic();
            if(!live()){monitor.close();return;}
            micRef.current=monitor;
          } catch { /* The manual My turn button stays available. */ }
        }
        function armInterrupt(){
          if(listening || !live() || !interruptible || !canUpload || !micRef.current || mutedRef.current) return;
          listening=listenDuringReply(micRef.current,()=>{
            if(!live() || mutedRef.current || timeUpRef.current) return;
            player.stop();setPhase('listening');
          });
          listenerRef.current=listening;
        }
        const parts=speechParts(msg.text);
        await player.speak(parts.map((text,i)=>({id:'call-'+msg.id+'-'+i,text,onAudible:()=>{
          armInterrupt();
          if(i===0 && speechEnded!==null) console.info('[kiki-call] reply audio ms',Math.round(performance.now()-speechEnded));
        }})));
        if(listening?.heard() && live() && !mutedRef.current && !timeUpRef.current) pendingSpeech=listening;
        else {listening?.abort();if(listenerRef.current===listening)listenerRef.current=null;}
      }
      // Warm the next likely lines while the learner is listening, using the selected voice.
      if(start.stage==='onboarding' && user.comfort_language==='English'){
        for(const text of ['What would you like English to help you do?','Is there a date or a milestone you have in mind?','How many days a week would you like us to chat?']) player.warmVoice(text);
      }
      await speakReply(start.kiki,!start.action);
      if (start.action === 'show_helpline') {
        setHelpline({ name: 'Tele-MANAS', number: '14416' });
        setPhase('paused');
        return;
      }
      if (start.action === 'end_call') return endRef.current('script');

      let silenceStage = 0; // 0 → "take your time" at 6 s; 1 → easier question at 12 s; 2 → just wait
      let pendingPrompts = []; // silence prompts Kiki said, saved with the next real turn
      while (live()) {
        if (timeUpRef.current) {
          await kikiSays({ id: 'timeup', text: TIME_UP_LINE });
          return endRef.current('time');
        }
        if (mutedRef.current) {
          setPhase('muted');
          await new Promise((r) => (unmuteRef.current = r));
          continue;
        }

        // Small gap so the tail of Kiki's voice isn't picked up as the user speaking.
        if(!pendingSpeech && !serverVoice) await new Promise((r) => setTimeout(r, 150));
        if (!live()) return;
        setPhase('listening');
        setInterim('');
        if(isAndroid && !serverVoice && !pendingSpeech && micRef.current){
          micRef.current.close();
          micRef.current=null;
        }
        let resolveInput;
        const input = new Promise(resolve => { resolveInput = resolve; });
        typedTurn.current = text => resolveInput({text,typed:true});
        const listener = pendingSpeech || (voiceAvailable ? listenForTurn({
          record:serverVoice,useStt:!serverVoice,
          lang: langRef.current,
          mic: micRef.current,
          silenceEndMs: serverVoice ? SPEECH_PAUSE_MS : start.silenceEndMs,
          onLevel: setLevel,
          onInterim: setInterim,
        }) : { done: input, abort: () => resolveInput({aborted:true}), heard: () => false });
        pendingSpeech=null;
        listenerRef.current = listener;
        // Silence handling: no sound at all for 6 s → a gentle prompt.
        const silenceTimer =
          voiceAvailable && silenceStage < 2 ? setTimeout(() => !listener.heard() && listener.abort('silence'), SILENCE_PROMPT_MS) : null;
        const turn = await Promise.race([listener.done,input]);
        typedTurn.current = null;
        if (turn.typed) listener.abort();
        clearTimeout(silenceTimer);
        listenerRef.current = null;
        setLevel(0);
        if (!live()) return;
        if(!turn.aborted && (turn.heardSpeech || turn.text)){
          speechEnded=performance.now()-(serverVoice && !turn.typed ? SPEECH_PAUSE_MS : 0);

        }
        if ((serverVoice || turn.interrupted) && !turn.aborted && !turn.typed && turn.heardSpeech) {
          try {
            if (!turn.audioBlob?.size) throw Error('empty recording');
            setPhase('thinking');
            turn.requestId=crypto.randomUUID();
            const result=await transcribeTurn(turn.audioBlob,start.callId,{id:turn.requestId,version,interrupted:turn.interrupted,responseMs:turn.responseMs,speechMs:turn.speechMs});
            turn.text=result.text;
            turn.reply=result.reply;
            turn.noise=!turn.text;
          } catch {

            serverVoice=false;
            voiceAvailable=browserSttSupported && !recognitionFailed;
            if(isAndroid){micRef.current?.close();micRef.current=null;}
            if(live()) addCaption({id:Date.now(),role:'system',text:voiceAvailable?'Please say that again. Switching to browser recognition.':'Voice recognition is unavailable. You can type your reply.'});
            continue;
          }
          if(!live()) return;
        }
        if (mentor && turn.error && turn.error !== 'no-speech') {
          recognitionFailed=true;
          if(canUpload && turn.error!=='not-allowed'){
            try {
              const recordingMic=micRef.current || await openMic();
              if(!live()){recordingMic.close();return;}
              micRef.current=recordingMic;
              serverVoice=true;
            } catch { /* Typing stays available if the microphone cannot open. */ }
          }
          voiceAvailable=serverVoice;
          addCaption({id:Date.now(),role:'system',text:voiceAvailable
            ? 'Live transcription is unavailable. Switching to voice recording.'
            : 'Voice recognition is unavailable. Type your reply below to continue.'});
          if(!turn.text) continue;
        }
        if (turn.error === 'not-allowed' || turn.error === 'service-not-allowed') {
          setError('Microphone blocked. Allow mic access for this site, then call again.');
          setPhase('error');
          return;
        }
        if (turn.abortReason === 'silence') {
          const line = mentor
            ? (user.comfort_language === 'Hindi' ? 'आराम से बोलिए। चाहें तो अपना जवाब लिख भी सकते हैं।' : localize('Take your time. You can also type your reply.', user.comfort_language) || 'Take your time. You can also type your reply.')
            : silenceStage === 0 ? lines.takeYourTime : lines.easyQuestion;
          silenceStage += 1;
          pendingPrompts.push(line);
          addCaption({ id: `s-${Date.now()}`, role: 'kiki', text: line, recasts: [] });
          await kikiSays({ id: `silence-${silenceStage}`, text: line });
          continue;
        }
        if (turn.aborted) continue; // muted or language switched: listen again
        if (!turn.text && !turn.noise) continue; // nothing heard at all

        if (turn.text) addCaption({ id: `u-${Date.now()}`, role: 'user', text: turn.text });
        setInterim('');
        setPhase('thinking');
        let res;
        try {
          const payload = {
            ...(mentor && {includeAudio:player.naturalVoiceAvailable(),requestId:turn.requestId||crypto.randomUUID(),exerciseVersion:version,typed:turn.typed,interrupted:turn.interrupted,responseMs:turn.responseMs,speechMs:turn.speechMs}),
            text: turn.text,
            sttConfidence: turn.confidence,
            noise: turn.noise || undefined,
            prompted: pendingPrompts.length ? pendingPrompts.join(' ') : undefined,
          };
          try { res = turn.reply || await api.callTurn(user.id,start.callId,payload); }
          catch (error) {
            if (!mentor || error.status) throw error;
            res = await api.callTurn(user.id,start.callId,payload);
          }
          setConnectionFailed(false);
          player.acceptReplyAudio(res.firstAudio);
          version = res.exerciseVersion;
          if(res.maxCallSeconds && callRef.current && res.maxCallSeconds<callRef.current.maxCallSeconds){
            callRef.current.maxCallSeconds=res.maxCallSeconds;
            if(callRef.current.warning) callRef.current.warning.atSeconds=Math.max(1,res.maxCallSeconds-60);
          }
          setExerciseLang(res.stage);
          pendingPrompts = [];
          silenceStage = 0;
        } catch (e) {

          if (e.status === 409) return endRef.current('closed');
          setConnectionFailed(true);
          addCaption({ id: `e-${Date.now()}`, role: 'system', text: 'Connection problem — say that again?' });
          continue;
        }
        if(live() && !res.action){
          const parts=speechParts(res.text);
          const firstAudio=player.warmVoice(parts[0]);
          if(parts[1]) player.warmVoice(parts[1]);
          await firstAudio;
        }

        if (!live() || timeUpRef.current) {if(!live()) return;continue;}
        if (typeof res.dial === 'number') setDial(res.dial);
        if (res.struggling) {
          addCaption({ id: `d-${Date.now()}`, role: 'system', text: `Kiki will use a bit more ${user.mother_tongue} for the rest of this call.` });
        }
        // Not understood: try the other language next time (often they switched languages).
        if (!mentor && res.noise && langs.length > 1) {
          const next = langs[(langs.indexOf(langRef.current) + 1) % langs.length];
          langRef.current = next;
          setLang(next);
          addCaption({ id: `l-${Date.now()}`, role: 'system', text: `Kiki is now listening for ${LANG_NAMES[next] || next}. Tap the language button to change it.` });
        }
        showUnlocked(res.unlocked);
        setSuggestion(res.suggestion || null);
        addCaption({ id: res.kikiMessageId, role: 'kiki', text: res.text, recasts: res.recasts });
        if (res.llmError === 'quota') addCaption({ id: `q-${Date.now()}`, role: 'system', text: 'The AI’s daily quota is used up, so Kiki is ending the call.' });
        else if (res.llmError === 'error') addCaption({ id: `q-${Date.now()}`, role: 'system', text: 'The AI didn’t answer in time; Kiki asked you to repeat.' });
        await speakReply({ id: res.kikiMessageId, text: res.text }, !res.action);
        if (!live()) return;

        if (res.action === 'show_helpline') {
          // Crisis: pause the call. No more listening; the helpline stays on screen.
          setHelpline(res.helpline || { name: 'Tele-MANAS', number: '14416' });
          setPhase('paused');
          return;
        }
        if (res.action === 'switch_to_voice_note') return endRef.current('noise');
        // Two unclear turns in a row: Kiki offers typing; put the cursor in the box.
        if (res.action === 'offer_typing') typedInput.current?.focus();
        if (res.action === 'end_call') return endRef.current('script');
      }
    };
    run();

    // Closing the tab mid-call still ends it on the server.
    const onHide = () => !mentor && callRef.current && !endingRef.current && api.callEndBeacon(user.id, callRef.current.callId);
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      if (runToken.current === token) runToken.current = null;
      confirmTyping.current?.();
      listenerRef.current?.abort();
      player.stop();
      micRef.current?.close();
      unmuteRef.current?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Timer + auto end at MAX_CALL_SECONDS ----
  useEffect(() => {
    const t = setInterval(() => {
      const c = callRef.current;
      if (!c) return;
      const sec = Math.floor((Date.now() - c.startedAtMs) / 1000);
      setElapsed(sec);
      // One minute left: Kiki says so once. The server ends the call at zero either way.
      if (mentor && c.warning && sec >= c.warning.atSeconds && sec < c.maxCallSeconds && !warnedRef.current) {
        warnedRef.current = true;
        addCaption({ id: 'warning', role: 'kiki', text: c.warning.text });
        kikiSays({ id: 'warning', text: c.warning.text });
      }
      if (sec >= c.maxCallSeconds && !timeUpRef.current) {
        timeUpRef.current = true;
        unmuteRef.current?.();
        if (mentor) {
          listenerRef.current?.abort();
          player.stop();
          const farewell = user.comfort_language === 'Hindi' ? 'आज का समय पूरा हुआ। फिर बात करेंगे!' : localize('Our time is up. Thanks for practising with me!', user.comfort_language) || 'Our time is up. Thanks for practising with me!';
          addCaption({id:'timeup',role:'kiki',text:farewell});
          runToken.current = null;
          Promise.race([kikiSays({id:'timeup',text:farewell}),new Promise(resolve=>setTimeout(resolve,3500))]).then(()=>endRef.current('time'));
          return;
        }
        listenerRef.current?.abort(); // if listening, wrap up now; if Kiki is talking, after her line
      }
    }, 500);
    return () => clearInterval(t);
  }, []);

  // While this screen is open, tell the server the call is alive. If the browser goes away, the
  // server closes the call shortly after the last heartbeat and charges only the time used.
  useEffect(() => {
    if (!mentor) return undefined;
    const t = setInterval(() => {
      const c = callRef.current;
      if (c?.callId && !endingRef.current) fetch('/mentor-api/call/' + c.callId + '/alive', { method: 'POST' }).catch(() => {});
    }, 10000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    captionsEnd.current?.scrollIntoView({ block: 'end' });
  }, [captions, interim, captionsOn]);

  const toggleMute = () => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    if (next) listenerRef.current?.abort();
    else unmuteRef.current?.();
  };

  const switchLang = () => {
    const next = langs[(langs.indexOf(langRef.current) + 1) % langs.length];
    langRef.current = next;
    setLang(next);
    listenerRef.current?.abort(); // restart listening in the new language
  };

  const status =
    {
      connecting: 'Calling…',
      kiki: 'Kiki is speaking…',
      listening: 'Listening…',
      thinking: 'Thinking…',
      muted: 'Muted — tap the mic to talk',
      ending: 'Call ended',
      paused: 'Call paused',
      error: 'Call failed',
    }[phase] || '';


  return (
    <div className="kiki-call absolute inset-0 z-40 flex flex-col text-white">
      {unlockToast && (
        <div className="pointer-events-none absolute inset-x-0 top-4 z-10 flex justify-center px-4" role="status" aria-live="assertive">
          <div className="animate-bounce rounded-full bg-white px-4 py-2 text-sm font-semibold text-wa-header shadow-lg">🎉 {unlockToast}</div>
        </div>
      )}

      <header className="kiki-call-heading">
        <h1>Kiki</h1>
        <span>{phase === 'connecting' ? 'Calling…' : clock(elapsed)}</span>
      </header>

      <section className="kiki-call-sheet" aria-label="Call controls and captions">
      <div className="flex flex-col items-center px-4 pb-3">
        <div className="text-center" role="status" aria-live="polite">
          <div className="text-base font-medium">{status}</div>
          {phase === 'listening' && <meter className="w-20" aria-label="Microphone level" min="0" max="1" value={level} />}
          {mentor && phase==='kiki' && !timeUpRef.current && <button type="button" onClick={()=>player.stop()} className="mt-2 rounded-full bg-white/15 px-4 py-2">My turn</button>}
          {phase==='confirmTyping' && <><p>Voice input is unavailable. You can use this call for typed practice.</p><button className="mt-3 rounded-full bg-white px-4 py-2 text-black" onClick={()=>confirmTyping.current?.()}>Join with typed replies</button></>}
          {(error || connectionFailed) && <a href="/rehearsal/index.html" className="block underline">Open offline practice demo</a>}
          {error && <p className="mt-2 max-w-[300px] text-sm text-white/85">{error}</p>}
        </div>
      </div>

      {/* Captions */}
      {captionsOn && phase !== 'error' && (
        <div className="mx-4 mb-3 max-h-[17dvh] min-h-[96px] overflow-y-auto rounded-2xl bg-black/25 px-4 py-3 text-[15px] leading-snug" aria-label="Live captions">
          {captions.length === 0 && !interim && <p className="text-sm text-white/60">Captions will appear here.</p>}
          {captions.map((c) => (
            <p key={c.id} className={'mb-2 ' + (c.role === 'user' ? 'text-right text-[#C8F7D8]' : c.role === 'system' ? 'text-center text-xs text-white/60' : 'text-white')}>
              {c.role === 'kiki' && <span className="mr-1.5 text-xs font-semibold text-wa-green">Kiki</span>}
              {c.role === 'kiki' ? <Highlighted text={c.text} recasts={c.recasts} /> : c.text}
            </p>
          ))}
          {phase === 'listening' && interim && <p className="mb-2 text-right italic text-[#C8F7D8]/70">{interim}</p>}
          <div ref={captionsEnd} />
        </div>
      )}

      {helpline && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 bg-[#0B3D36]/95 px-8 text-center" role="alertdialog" aria-label="Helpline">
          <div className="text-lg font-semibold leading-snug">You don’t have to go through this alone.</div>
          <div className="rounded-2xl bg-white px-6 py-5 text-wa-ink shadow-xl">
            <div className="text-sm text-wa-muted">{helpline.name}</div>
            <div className="text-4xl font-bold tracking-wide">{helpline.number}</div>
            <div className="mt-1 text-sm">free, 24/7</div>
          </div>
          <a href={`tel:${helpline.number}`} className="w-full max-w-[260px] rounded-full bg-wa-green py-3 text-base font-semibold text-wa-header shadow">
            📞 Call {helpline.number}
          </a>
          <p className="text-xs text-white/70">Kiki has paused this call.</p>
          <button type="button" onClick={() => endCall('helpline')} className="rounded-full bg-white/15 px-5 py-2 text-sm">
            End call
          </button>
        </div>
      )}

      {/* Demo mode: Kiki follows a script, so show what to say next */}
      {demoMode && suggestion && phase === 'listening' && (
        <div className="mx-4 mb-3 rounded-2xl border border-white/15 bg-white/10 px-4 py-2.5 text-sm">
          <div className="text-[11px] uppercase tracking-wide text-white/60">Demo script · try saying</div>
          <div className="mt-0.5 font-medium">“{suggestion}”</div>
        </div>
      )}

      {mentor && phase === 'listening' && <form className="mx-4 mb-3 flex gap-2" onSubmit={e=>{
        e.preventDefault();
        if (typedReply.trim()) { typedTurn.current?.(typedReply.trim()); setTypedReply(''); }
      }}>
        <input ref={typedInput} className="min-w-0 flex-1 rounded-lg px-3 py-2 text-black" aria-label="Type your reply" placeholder="Or type your reply" value={typedReply} maxLength={1500} onChange={e=>setTypedReply(e.target.value)} />
        <button disabled={!typedReply.trim()} className="px-3">Send</button>
      </form>}
      {/* Controls */}
      <div className="flex flex-col items-center gap-3 px-6 pb-8" style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}>
        {phase === 'listening' && interim && (
          <button
            type="button"
            onClick={() => listenerRef.current?.finishNow()}
            className="rounded-full bg-wa-green px-5 py-2 text-sm font-semibold text-wa-header shadow active:scale-95"
          >
            Done talking ✓
          </button>
        )}
        <details className="w-full max-w-[300px] text-center text-sm">
          <summary>Language mix</summary>
          <LanguageDial dial={dial} target={user.target_lang} mother={user.mother_tongue} />
        </details>
        <button
          type="button"
          onClick={switchLang}
          disabled={langs.length < 2 || phase === 'error' || phase === 'ending'}
          className="rounded-full bg-white/10 px-3 py-1 text-xs text-white/85"
          aria-label={`Kiki listens for ${LANG_LABEL[lang] || lang}. Tap to change.`}
        >
          Listening for: <span className="font-semibold">{LANG_LABEL[lang] || lang}</span>
          {langs.length > 1 && ' ⇄'}
        </button>
        <div className="flex items-center justify-center gap-6 rounded-[32px] bg-black/20 px-6 py-3">
          <RoundButton label={captionsOn ? 'Hide captions' : 'Show captions'} onClick={() => setCaptionsOn((v) => !v)} active={captionsOn}>
            {Icon.cc}
          </RoundButton>
          <RoundButton label={muted ? 'Unmute' : 'Mute'} onClick={toggleMute} active={muted} disabled={phase === 'error' || phase === 'ending'}>
            {muted ? Icon.micOff : Icon.mic}
          </RoundButton>
          <RoundButton label="End call" onClick={() => endCall('user')} danger disabled={phase === 'ending'}>
            {Icon.end}
          </RoundButton>
        </div>
      </div>
      </section>
    </div>
  );
}
