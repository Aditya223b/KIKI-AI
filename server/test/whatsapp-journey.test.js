import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kiki-journey-'));
Object.assign(process.env,{DATA_DIR:dir,KIKI_WORKER_TOKEN:'worker-test',KIKI_PUBLIC_ORIGIN:'https://practice.example',
  ANTHROPIC_API_KEY:'',ELEVENLABS_API_KEY:'',GEMINI_API_KEY:'',OPENAI_API_KEY:'',SARVAM_API_KEY:''});
const {landingServer}=await import('../public.js');
await import('../services/whatsappMentor.js');
await import('../services/whatsappNotify.js');
const {workerJobs}=await import('../routes/enrollment.js');
const {db,users}=await import('../db.js');
const {queueDue,journeyReply}=await import('../services/whatsappJourney.js');
test('verified WhatsApp learner opens a private browser call, receives one recap and controls reminders',async()=>{
  const app=express().use(express.json()).use('/internal/enrollment',workerJobs);
  app.use(landingServer(app));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const url='http://127.0.0.1:'+server.address().port;
  const post=(route,body,headers={})=>fetch(url+route,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  const worker=(route,body={})=>post('/internal/enrollment/'+route,body,{authorization:'Bearer worker-test'}).then(r=>r.json());
  const id='mentor-one';
  const reply=async text=>(await worker('reply',{id,text,voice:true})).line;
  try {
    const signup=await (await post('/signup/start',{phone:'+15550101234',consent:true,adult:true,src:'NIT2026'})).json();
    const {job}=await worker('claim');
    await worker('delivered',{...job,learner:id});
    assert.equal((await post('/signup/verify',{challenge:signup.challenge,code:job.payload})).status,200);
    // A returning learner may also be registered in the older follow-up outbox.
    db.prepare('INSERT INTO wa_learners VALUES(?,?)').run(id,Date.now());
    const welcome=(await worker('claim')).job;
    assert.doesNotMatch(welcome.payload,/18/);
    assert.match(welcome.payload,/call me now/);
    assert.ok(users.get(id).adult_at);
    await worker('delivered',{...welcome,learner:id});
    assert.equal(users.get(id).source_code,'NIT2026');
    for (const [other,answer] of [['minor','I am 16'],['mixed','हाँ']]) {
      users.create(other);
      const {joinJourney}=await import('../services/whatsappJourney.js');
      joinJourney(other);
      const result=journeyReply(other,answer,true);
      if(other==='minor') {
        assert.match(result,/adults/);
        assert.match(journeyReply(other,'call me',true),/adults/);
      } else {
        assert.match(result,/voice note/i);
        assert.match(journeyReply(other,"Please speak Hindi",true),/वॉइस नोट/);
        assert.match(journeyReply(other,'मुझे नौकरी के लिए अंग्रेज़ी चाहिए',true),/किस दिन/);
        assert.match(journeyReply(other,'कोई तारीख तय नहीं',true),/पाँच मिनट/);
        assert.equal(users.get(other).deadline_date,null);
      }
    }
    const {joinJourney}=await import('../services/whatsappJourney.js');
    const nowForNotes=Date.parse('2026-12-13T09:00:00+05:30');
    const note=(learner,text)=>journeyReply(learner,text,true,nowForNotes);
    for(const learner of ['one-note','deadline-first','no-deadline','ambiguous-age']) {
      users.create(learner);
      joinJourney(learner);
    }
    const handoff=note('one-note','Yes, I am 24. I am not confident in English and I have an interview on Friday.');
    assert.match(handoff,/five-minute browser call/);
    assert.doesNotMatch(handoff,/https?:/);
    assert.equal(users.get('one-note').deadline_date,'2026-12-18');
    assert.equal(users.get('one-note').goal_category,'job');
    note('deadline-first','yes');
    assert.match(note('deadline-first','Friday'),/what brought you/i);
    assert.ok(!users.get('deadline-first').goal_text);
    assert.match(note('deadline-first','I freeze in interviews'),/five-minute browser call/);
    assert.equal(users.get('deadline-first').deadline_date,'2026-12-18');
    note('no-deadline','yes');
    assert.match(note('no-deadline','I am not fluent and I feel nervous'),/take it slowly/);
    assert.match(note('no-deadline','कोई तारीख तय नहीं'),/five-minute browser call/);
    assert.equal(users.get('no-deadline').comfort_language,'English');
    assert.equal(users.get('no-deadline').deadline_date,null);
    assert.match(note('ambiguous-age','I am not confident in English'),/18 or older/);
    assert.ok(!users.get('ambiguous-age').adult_at);
    for(const stage of ['age','goal','deadline']) {
      const impatient='request-at-'+stage;
      users.create(impatient);joinJourney(impatient);
      if(stage!=='age') note(impatient,'I am 24');
      if(stage==='deadline') note(impatient,'I manage deliveries');
      let result=note(impatient,'Call me, call me.');
      if(stage==='age') {
        assert.match(result,/before I send your browser-call link, are you 18/i);
        result=note(impatient,'Yes.');
      }
      assert.match(result,/link:call/);
      assert.equal(users.get(impatient).mentor_step,6);
    }
    assert.doesNotMatch(await reply('later'),/https/);
    const link=await reply('call me now');
    const key=link.split('#join=')[1];
    assert.equal(key.length,64);
    const join=await post('/signup/join',{key});
    assert.equal(join.status,200);
    assert.equal((await post('/signup/join',{key})).status,401);
    const cookie=join.headers.get('set-cookie').split(';')[0];
    const session=await (await fetch(url+'/mentor-api/session',{headers:{cookie}})).json();
    assert.equal(session.user.id,id);
    const call=await (await post('/mentor-api/call/start',{userId:'other'},{cookie})).json();
    assert.ok(call.callId);
    assert.equal(call.stage,'onboarding');
    assert.match(call.kiki.text,/What do you do/);
    assert.equal(call.maxCallSeconds,300);
    const stt=url+'/mentor-api/call/'+call.callId+'/transcribe';
    const clip={method:'POST',headers:{'content-type':'audio/mp4'},body:Buffer.from('fixture')};
    assert.equal((await fetch(stt,clip)).status,401);
    assert.equal((await fetch(stt,{...clip,headers:{...clip.headers,cookie}})).status,503);
    const onboardTurn=async (text,exerciseVersion)=> (await post('/mentor-api/turn',{
      callId:call.callId,mode:'call',text,typed:true,requestId:'onboard-'+exerciseVersion,exerciseVersion
    },{cookie})).json();
    const detail=await onboardTurn('I work in a school',0);
    assert.equal(detail.stage,'onboarding');
    assert.deepEqual(await onboardTurn('I work in a school',0),detail);
    assert.match(detail.text,/English to help/);
    assert.match((await onboardTurn('I have a job interview',1)).text,/milestone/i);
    assert.match((await onboardTurn('I wanna do it by next month',2)).text,/days a week/i);
    assert.equal(JSON.parse(users.get(id).call_profile).timing,'I wanna do it by next month');
    assert.equal((await onboardTurn('Three days a week',3)).stage,'think');
    const savedProfile=JSON.parse(users.get(id).call_profile);
    assert.equal(savedProfile.situation,'I work in a school');
    assert.equal(savedProfile.cadence,'Three days a week');
    assert.equal(users.get(id).preferred_minutes,5);
    for(let i=0;i<2;i++) assert.equal((await post('/mentor-api/call/end',{callId:call.callId},{cookie})).status,200);
    assert.equal((await fetch(stt,{...clip,headers:{...clip.headers,cookie}})).status,409);
    const recap=(await worker('claim')).job;
    assert.equal(recap.type,'recap');
    assert.equal(Buffer.from(recap.image,'base64').readUInt32BE(16),1080);
    assert.equal((await worker('outbox/claim')).job,null);
    assert.match(recap.payload,/out of practice credits/);
    // The recap links to the dashboard with a signed token that signs a fresh browser in.
    const wa=recap.payload.match(/https:\/\/practice\.example\/me\?wa=([^\s#]+)/)[1];
    const linked=await post('/mentor-api/link',{token:wa});
    assert.equal(linked.status,200);
    assert.equal((await linked.json()).user.id,id);
    const plan=db.prepare('SELECT page_token FROM plans WHERE user_id=?').get(id).page_token;
    const data=await (await fetch(url+'/mentor-api/plans/'+plan,{headers:{cookie}})).json();
    assert.equal(data.calls,1);
    assert.equal(data.goal,'I have a job interview');
    await worker('delivered',{id:recap.id,lease:recap.lease,learner:id});
    assert.equal((await worker('claim')).job,null);
    // Tomorrow (India time): the learner has not practised yet that day.
    assert.match(await reply('call me'),/coffee/);
    process.env.KIKI_TRIAL_CALLS='2'; // Exercise reminders with an eligible balance.
    const tomorrow=new Date(Date.now()+19800000+86400000).toISOString().slice(0,10);
    const at=clock=>Date.parse(tomorrow+'T'+clock+':00+05:30');
    const now=at('08:00');
    assert.equal(journeyReply(id,'daily at 8 PM',false,now),'Done, every day at 8 PM ⏰');
    queueDue(at('20:00')); queueDue(at('20:00'));
    assert.equal(db.prepare("SELECT count(*) n FROM outbound_notes WHERE type='prompt'").get().n,1);
    assert.equal(journeyReply(id,'stop',false,at('20:00')),'Okay, I’ll stay quiet. Message me anytime 🙂');
    assert.equal(db.prepare("SELECT count(*) n FROM outbound_notes WHERE type='prompt'").get().n,0);
    assert.equal(journeyReply(id,'tomorrow at 6 AM',true,now),'Done, 6 AM tomorrow ⏰');
    queueDue(at('06:00')+86400000);
    assert.match(db.prepare("SELECT payload FROM outbound_notes WHERE type='prompt'").get().payload,/\{\{link:call\}\}/);
  } finally {await new Promise(r=>server.close(r));db.close();fs.rmSync(dir,{recursive:true,force:true});}
});
