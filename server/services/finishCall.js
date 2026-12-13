import { queuePracticeRecap } from './whatsappJourney.js';
import { db, calls, messages } from '../db.js';
import { forgetCall } from './brain.js';
import { buildRecap, postRecap } from './recap.js';
import { settle } from './minutesBank.js';

export const finishCall = db.transaction((user, call) => {
  const alreadyEnded = Boolean(calls.get(call.id).ended_at);
  if (user.mentor_step === 6 && !alreadyEnded) {
    const mentor = db
      .prepare('SELECT seconds FROM mentor_calls WHERE call_id=?')
      .get(call.id);
    if (mentor)
      db.prepare(
        'UPDATE calls SET ended_at=? WHERE id=? AND ended_at IS NULL',
      ).run(
        new Date(
          Math.min(
            Date.now(),
            Date.parse(call.started_at) + mentor.seconds * 1000,
          ),
        ).toISOString(),
        call.id,
      );
  }
  const ended = calls.end(call.id);
  settle(ended);
  forgetCall(call.id);
  const durationSec = Math.max(
    0,
    Math.round(
      (Date.parse(ended.ended_at) - Date.parse(ended.started_at)) / 1000,
    ),
  );
  let log = null;
  let recap = null;
  if (!alreadyEnded) {
    recap = buildRecap({ user, call: ended, durationSec });
    log = recap
      ? postRecap(user.id, recap)
      : messages.add({
          userId: user.id,
          callId: call.id,
          role: 'kiki',
          text: 'Voice call',
          kind: 'system',
          meta: { callLog: { durationSec, turns: calls.kikiTurns(call.id) } },
        });
  }

  if (!alreadyEnded && user.mentor_step===6) queuePracticeRecap(user,ended,recap,durationSec);
  return { durationSec, recap, messages: log ? [log] : [] };
});

export function finishExpired(user) {
  const open = db
    .prepare(
      'SELECT c.*,m.seconds FROM calls c JOIN mentor_calls m ON m.call_id=c.id WHERE c.user_id=? AND c.ended_at IS NULL',
    )
    .all(user.id);
  for (const call of open) {
    if (Date.now() >= Date.parse(call.started_at) + call.seconds * 1000)
      finishCall(user, call);
  }
}
