import { queuePracticeRecap } from './whatsappJourney.js';
import { db, calls, messages } from '../db.js';
import { forgetCall } from './brain.js';
import { buildRecap, postRecap } from './recap.js';
import { settle } from './minutesBank.js';

// Code that reacts to a call ending for the first time (e.g. the WhatsApp follow-up).
// A failing listener is logged and never undoes the hang-up.
const finishListeners = [queuePracticeRecap];
export function onCallFinished(fn) {
  finishListeners.push(fn);
}

// Options: endedAt closes the call at that moment (the browser went away; charge only the time
// used); free leaves the call uncharged (a crisis ended it).
export const finishCall = db.transaction((user, call, { endedAt = null, free = false } = {}) => {
  const alreadyEnded = Boolean(calls.get(call.id).ended_at);
  if (!alreadyEnded && endedAt)
    db.prepare('UPDATE calls SET ended_at=? WHERE id=? AND ended_at IS NULL').run(
      new Date(Math.max(Date.parse(call.started_at), Math.min(endedAt, Date.now()))).toISOString(), call.id);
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
  settle(ended, { free });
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

  if (!alreadyEnded)
    for (const fn of finishListeners) {
      try {
        fn(user, ended, recap, durationSec);
      } catch {
        console.warn('A call follow-up could not be queued.');
      }
    }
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
