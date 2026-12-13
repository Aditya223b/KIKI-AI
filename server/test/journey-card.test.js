import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
process.env.DATA_DIR=mkdtempSync(tmpdir()+'/journey-card-');
const {db,users,calls,messages}=await import('../db.js');
await import('../routes/mentor.js');
const {saveJourneyCard,cardPng,journeyTarget}=await import('../services/journeyCard.js');
test('the avatar uses observed speech evidence and cannot move backwards',()=>{
  users.create('card');
  db.prepare("UPDATE users SET goal_text='job interview' WHERE id='card'").run();
  const user=users.get('card');
  function conversation(ms,clear,typed=false){
    const call=calls.create(user.id);
    const target=journeyTarget(user);
    messages.add({userId:user.id,callId:call.id,role:'user',text:'I work as a teacher',kind:'call',meta:{typed,responseMs:ms,speechMs:1800}});
    messages.add({userId:user.id,callId:call.id,role:'kiki',text:'Tell me more.',kind:'call',meta:{journey:{target,structure:'work as',clear}}});
    return saveJourneyCard(user,calls.end(call.id));
  }
  assert.equal(conversation(2300,true).passed.length,0);
  assert.equal(conversation(1000,true,true).passed.length,0);
  const card=conversation(1900,true);
  assert.deepEqual(card.passed,['About you']);
  assert.deepEqual(conversation(2500,false).passed,card.passed);
  const image=cardPng(card);
  assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],[1080,1350]);
});
