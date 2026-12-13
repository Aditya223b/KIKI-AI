import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyFocus, coachReply } from '../services/conversationCoach.js';

test('daily focus advances from observed evidence only on a later practice day', () => {
  const today = dailyFocus('job', null, '2026-12-13');
  assert.equal(dailyFocus('job', today, '2026-12-14').index, 0);
  today.evidence = 'I schedule all the hospital deliveries.';
  assert.equal(dailyFocus('job', today, today.day).index, 0);
  assert.equal(dailyFocus('job', today, '2026-12-14').index, 1);
  assert.equal(dailyFocus('study', today, today.day).index, 0);
});

test('invented evidence cannot advance the focus', async () => {
  const context = {learner: 'What does articulate mean?'};
  const out = await coachReply(context, async () => ({json:{
    reply: 'It means expressing an idea clearly.', evidence:'I schedule deliveries.'}}));
  assert.equal(out.evidence, null);
});
