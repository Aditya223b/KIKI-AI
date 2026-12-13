import test from 'node:test';
import assert from 'node:assert/strict';

let recognition;
class Recognition {
  start(){ recognition=this; }
  abort(){ this.onend?.(); }
  stop(){ this.onend?.(); }
}
globalThis.window={SpeechRecognition:Recognition};
const {listenForTurn}=await import('./turn.js');

test('interim words are revised in place and only the final transcript is submitted',async()=>{
  const captions=[];
  const listener=listenForTurn({lang:'en-IN',mic:null,onInterim:text=>captions.push(text)});
  for(const [transcript,isFinal] of [['I like rain',false],['I like trains.',true]]){
    const alternatives=Object.assign([{transcript,confidence:.9}],{isFinal});
    recognition.onresult({results:[alternatives]});
  }
  listener.finishNow();
  const turn=await listener.done;
  assert.deepEqual(captions,['I like rain','I like trains.']);
  assert.equal(turn.text,'I like trains.');
  assert.equal(turn.audioBlob,null);
});

test('unreachable browser speech service returns an error promptly for voice fallback',async()=>{
  const listener=listenForTurn({lang:'en-IN',mic:null});
  recognition.onerror({error:'network'});
  assert.equal((await listener.done).error,'network');
});
