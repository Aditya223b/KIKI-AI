import test from 'node:test';
import assert from 'node:assert/strict';
import {listenDuringReply} from './bargeIn.js';

test('sustained speech cancels playback once and keeps the opening audio', async()=>{
  let processor,interruptions=0;
  const connection={connect(){},disconnect(){}};
  const context={sampleRate:48000,createScriptProcessor(){return processor={...connection};},createGain(){return {...connection,gain:{}};}};
  const mic={context,source:connection,stream:{getAudioTracks:()=>[{getSettings:()=>({echoCancellation:true})}]}};
  const turn=listenDuringReply(mic,()=>interruptions++);
  const frame=level=>processor.onaudioprocess?.({inputBuffer:{getChannelData:()=>new Float32Array(2048).fill(level)}});
  for(let i=0;i<80;i++) frame(0);
  frame(.1);frame(0);assert.equal(interruptions,0);
  for(let i=0;i<12;i++) frame(.12);
  for(let i=0;i<25;i++) frame(0);
  const result=await turn.done;
  assert.equal(interruptions,1);
  const samples=new Int16Array(await result.audioBlob.arrayBuffer(),44);
  assert.ok(samples.filter(s=>s>0).length>=8000);
  assert.ok(samples.length<2*16000);
  turn.abort();
});
