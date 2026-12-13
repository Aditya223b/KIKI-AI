import test from 'node:test';
import assert from 'node:assert/strict';
import {listenDuringReply} from './bargeIn.js';

test('sustained speech cancels playback once and keeps the opening audio', async()=>{
  let processor,interruptions=0;
  const connection={connect(){},disconnect(){}};
  const context={sampleRate:48000,createScriptProcessor(){return processor={...connection};},createGain(){return {...connection,gain:{}};}};
  const mic={context,source:connection,stream:{getAudioTracks:()=>[{getSettings:()=>({echoCancellation:true})}]}};
  const turn=listenDuringReply(mic,()=>interruptions++);
  const frame=level=>processor.onaudioprocess?.({inputBuffer:{getChannelData:()=>Float32Array.from({length:2048},(_,i)=>level*Math.sin(2*Math.PI*220*i/48000))}});
  for(let i=0;i<80;i++) frame(0);
  frame(.1);frame(0);assert.equal(interruptions,0);
  for(let i=0;i<40;i++) frame(.12);
  assert.equal(interruptions,0);
  for(let i=0;i<6;i++) frame(0);
  for(let i=0;i<20;i++) frame(i%4===0 ? 0 : i%4<2 ? .07 : .15);
  for(let i=0;i<40;i++) frame(0);
  const result=await turn.done;
  assert.equal(interruptions,1);
  const samples=new Int16Array(await result.audioBlob.arrayBuffer(),44);
  assert.ok(samples.filter(s=>s!==0).length>=8000);
  assert.ok(samples.length<2.5*16000);
  turn.abort();
});
