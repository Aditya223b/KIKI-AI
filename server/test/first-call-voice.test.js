import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'kiki-first-call-'));
const {onboardingAnswer}=await import('../services/callOnboarding.js');
const user={comfort_language:'English'};
test('a clarification takes the whole turn without collecting a profile fact',async()=>{
  const spoken='Wait, what does flipping mean?';
  const result=await onboardingAnswer(user,{},spoken,true,[{role:'kiki',text:'Are you flipping the dosa?'}],
    async()=>({json:{reply:'Turning the dosa over so the other side cooks.', evidence:spoken}}));
  assert.equal(result.text,'Turning the dosa over so the other side cooks.');
  assert.deepEqual(result.profile,{});
  assert.equal(result.evidence,null);
});
test('without a model a switch from food to travel stays on topic and does not invent a deadline',async()=>{
  const profile={situation:'I teach',goal:'English at work'};
  const food=await onboardingAnswer(user,profile,'My dad makes dosa.',false);
  assert.match(food.text,/like most/);
  const travel=await onboardingAnswer(user,profile,'I want to travel next week.',false,[{role:'kiki',text:food.text}]);
  assert.match(travel.text,/got there/);
  assert.deepEqual(travel.profile,profile);
  assert.equal(travel.dated,null);
});

test('answers from the reported call advance once even when there is no model or exact deadline',async()=>{
  for(const spoken of ['I wanna do it by next month','In a month.','Next week or next month','18th December 18th December','Next week','Around the 18th somewhere','I’m still figuring it out']){
    const history=[{role:'kiki',text:'Is there a date or a milestone you have in mind?'}];
    const result=await onboardingAnswer(user,{situation:'college',goal:'interview'},spoken,true,history,
      async()=>{throw Error('model unavailable');});
    assert.ok(result.profile.timing,spoken);
    assert.equal(result.next,'cadence',spoken);
    assert.match(result.text,/days a week/,spoken);
    if(spoken==='Next week or next month') assert.equal(result.dated,null);
    const done=await onboardingAnswer(user,result.profile,'Whenever I have a break',false,[{role:'kiki',text:result.text}]);
    assert.equal(done.next,undefined);
  }
});
