import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kiki-signup-'));
Object.assign(process.env,{DATA_DIR:dir,KIKI_WORKER_TOKEN:'integration-test',ANTHROPIC_API_KEY:'',ELEVENLABS_API_KEY:'',GEMINI_API_KEY:'',OPENAI_API_KEY:'',SARVAM_API_KEY:''});
const {landingServer}=await import('../public.js');
const {workerJobs}=await import('../routes/enrollment.js');
const {messages,db,users}=await import('../db.js');
const {recall}=await import('../services/context.js');
const {default:userRouter}=await import('../routes/user.js');
const {default:turnRouter}=await import('../routes/turn.js');
const {default:callRouter}=await import('../routes/call.js');
const app=express().use(express.json());
app.use('/internal/enrollment',workerJobs);
app.use('/api/user',userRouter);
app.use('/api/turn',turnRouter);
app.use('/api/call',callRouter);
async function listen(app) {
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  return {url:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(resolve=>server.close(resolve))};
}
test('WhatsApp login, welcome delivery, account isolation and cross-channel recall', async () => {
  const priv=await listen(app), pub=await listen(landingServer(app));
  const post=(url,body={},headers={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const worker=(action,body)=>post(priv.url+'/internal/enrollment/'+action,body,{authorization:'Bearer integration-test'});
  const phone='+15550101011', learner='verified_learner';
  try {
    assert.equal((await post(pub.url+'/api/user',{id:learner})).status,401);
    assert.equal((await post(pub.url+'/internal/enrollment/claim')).status,404);
    assert.equal((await post(priv.url+'/internal/enrollment/claim')).status,403);
    for (const adult of [false,null,undefined]) assert.equal((await post(pub.url+'/signup/start',{phone,consent:true,adult})).status,400);
    assert.equal((await (await worker('claim')).json()).job,null);
    async function login() {
      const response=await post(pub.url+'/signup/start',{phone,consent:true,adult:true});
      assert.equal(response.status,202);
      const {challenge}=await response.json();
      const {job}=await (await worker('claim',{sender:'15550109876'})).json();
      assert.equal(job.type,'code');
      assert.equal(job.phone,phone);
      assert.equal(job.challenge,challenge);
      assert.equal((await post(pub.url+'/signup/verify',{challenge,code:job.payload})).status,401);
      assert.equal((await worker('delivered',{...job,learner})).status,200);
      assert.equal((await post(pub.url+'/signup/verify',{challenge,code:'000000'})).status,401);
      const login=await post(pub.url+'/signup/verify',{challenge,code:job.payload});
      assert.equal(login.status,200);
      assert.equal((await login.json()).chatUrl,'https://wa.me/15550109876');
      assert.equal((await post(pub.url+'/signup/verify',{challenge,code:job.payload})).status,401);
      return login.headers.get('set-cookie').split(';')[0];
    }
    const cookie=await login();
    let sent=0;
    for (;;) {
      const {job}=await (await worker('claim')).json();
      if (!job) break;
      assert.equal(job.type,'voice');
      assert.equal(job.phone,phone);
      await worker('delivered',{...job,learner}); sent++;
    }
    assert.equal(sent,1);
    await login();
    const repeat=(await (await worker('claim')).json()).job;
    assert.equal(repeat.type,'voice');
    assert.match(repeat.payload,/Kiki/i);
    const page=await (await fetch(pub.url+'/signup/session',{headers:{cookie}})).json();
    assert.equal(page.chatUrl,'https://wa.me/15550109876');
    await worker('delivered',{...repeat,learner});
    assert.equal((await (await worker('claim')).json()).job,null);
    const profile=await (await post(pub.url+'/api/user',{id:'another_learner'},{cookie})).json();
    assert.equal(profile.user.id,learner);
    const check=await (await post(pub.url+'/api/turn',{mode:'chat',channel:'whatsapp',text:'Hi, can you hear me?'},{cookie})).json();
    assert.equal(check.user.step,profile.user.step);
    assert.equal(check.messages.at(-1).text,'Your message came through. I’m here.');
    users.update(learner,{mother_tongue:'Hindi',target_lang:'English',onboarded:1});
    const submit=(route,body)=>post(pub.url+'/api/'+route,body,{cookie}).then(r=>r.json());
    await submit('turn',{text:'I work at a pottery studio',typed:true,channel:'whatsapp'});
    const {callId}=await submit('call/start',{});
    assert.ok(callId);
    await submit('turn',{mode:'call',callId,text:'My next exhibition is in Jaipur'});
    for(let i=0;i<20;i++) messages.add({userId:learner,role:'user',text:'An unrelated recent turn'});
    messages.add({userId:'outsider',role:'user',text:'My pottery password is hidden'});
    const context=recall(learner,'pottery exhibition');
    assert.match(context,/studio/); assert.match(context,/Jaipur/); assert.doesNotMatch(context,/hidden/);
    assert.ok(db.prepare('SELECT count(*) n FROM context_jobs').get().n>=22);
    const {deleteLearner}=await import('../services/learnerAccount.js');
    deleteLearner(learner);
    assert.doesNotMatch(recall(learner,'pottery'),/studio/);
  } finally { await pub.close(); await priv.close(); db.close(); fs.rmSync(dir,{recursive:true,force:true}); }
});
