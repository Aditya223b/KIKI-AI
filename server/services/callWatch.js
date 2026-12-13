// The server ends English-coaching calls itself, whatever the browser does:
//  - at 0 minutes left (the call's reserved length is up), charged up to that moment;
//  - when the browser has gone quiet (no turn or heartbeat for policies.json's
//    callIdleCloseSeconds), closed at the last sign of life, so only the time used is charged.
import { db, users } from '../db.js';
import { rules } from './policy.js';
import { finishCall } from './finishCall.js';

export function sweepCalls(now = Date.now()) {
  const open = db
    .prepare('SELECT c.*, m.seconds, m.last_seen FROM calls c JOIN mentor_calls m ON m.call_id=c.id WHERE c.ended_at IS NULL')
    .all();
  const closed = [];
  for (const call of open) {
    const user = users.get(call.user_id);
    if (!user) continue;
    const started = Date.parse(call.started_at);
    const lastSeen = call.last_seen ?? started;
    try {
      if (now >= started + call.seconds * 1000) {
        finishCall(user, call);
        closed.push({ id: call.id, why: 'time_up' });
      } else if (now - lastSeen >= rules.callIdleCloseSeconds * 1000) {
        finishCall(user, call, { endedAt: lastSeen });
        closed.push({ id: call.id, why: 'browser_gone' });
      }
    } catch {
      console.warn('[calls] could not close an open call');
    }
  }
  return closed;
}

export function startCallWatch(everyMs = 5000) {
  const timer = setInterval(() => sweepCalls(Date.now()), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
