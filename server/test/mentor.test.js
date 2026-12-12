import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import express from 'express';

test('no-key mentor journey, attribution, resume, isolation and first-call handoff',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'kiki-mentor-'));
  Object.assign(process.env,{DATA_DIR:dir,ANTHROPIC_API_KEY:'',GEMINI_API_KEY:'',OPENAI_API_KEY:'',SARVAM_API_KEY:'',ELEVENLABS_API_KEY:''});
  const {default:mentor,keywordGoal,deadline}=await import('../routes/mentor.js');
  const {db}=await import('../db.js');
  assert.deepEqual(['नौकरी','IELTS','Gulf','family'].map(keywordGoal),['job','study','abroad','personal']);
  assert.equal(deadline('in ten days','2026-12-13').deadline_date,'2026-12-23');
  assert.equal(deadline('tomorrow','2026-12-13').plan_length_days,1);
  const app=express().use('/mentor-api',mentor),s=await new Promise(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));});
  t.after(async()=>{await new Promise(r=>s.close(r));db.close();rmSync(dir,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+s.address().port+'/mentor-api/';
  const post=(route,data,cookie='')=>fetch(url+route,{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify(data)});
  assert.equal((await post('begin',{adult:false})).status,400);
  const [one,two]=await Promise.all(['NIT2026','unknown'].map(src=>post('begin',{adult:true,src})));
  const cookie=one.headers.get('set-cookie').split(';')[0],other=two.headers.get('set-cookie').split(';')[0];
  assert.equal((await one.json()).user.source_channel,'d2b');assert.equal((await two.json()).user.source_code,'organic');
  async function answer(step,fields){const r=await post('answer',{step,...fields},cookie);assert.equal(r.status,200);return r.json();}
  await answer(1,{text:'हिंदी'});await answer(2,{text:'अगले सप्ताह मेरा नौकरी का इंटरव्यू है।',voice:true});
  assert.equal((await post('answer',{step:2,text:'duplicate'},cookie)).status,409);
  const resume=await (await fetch(url+'session',{headers:{cookie}})).json();assert.equal(resume.step,3);assert.equal(resume.user.goal_category,'job');
  await answer(3,{noDeadline:true,days:15,text:'15 दिन'});
  await answer(4,{text:'शाम 7 बजे दस मिनट',voice:true});
  const done=await answer(5,{text:'Today I went to college.'});assert.equal(done.step,6);
  assert.equal(done.user.call_time,'19:00');assert.equal(done.user.preferred_minutes,10);assert.equal(done.user.deadline_date,null);assert.equal(done.user.plan_length_days,15);assert.ok(done.user.start_dial>=10&&done.user.start_dial<=40);
  assert.equal((await (await fetch(url+'session',{headers:{cookie:other}})).json()).step,1);
  assert.equal((await post('call/start',{},other)).status,409);
  const call=await (await post('call/start',{},cookie)).json();assert.ok(call.callId);assert.equal(call.maxCallSeconds,300);assert.equal(call.demoMode,true);
});
