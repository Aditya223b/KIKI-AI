// POST /api/call/start, POST /api/call/end
import { Router } from 'express';
import { users, messages, calls } from '../db.js';
import { config } from '../config.js';
import { greeting, demoMode, forgetCall } from '../services/brain.js';
import { buildRecap, postRecap } from '../services/recap.js';
import { publicUser } from '../services/userView.js';

import { startExercise, capEnd } from '../services/mentorCall.js';

const router = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function ownCall(user, callId) {
  const call = calls.get(Number(callId));
  return call && call.user_id === user.id ? call : null;
}

// Start a call: Kiki speaks first.
router.post('/start', wrap(async (req, res) => {
  const user = users.get(req.body?.userId);
  if (!user) return res.status(404).json({ error: 'user_not_found' });
  const pu = publicUser(user);
  if (!pu.pair) return res.status(409).json({ error: 'not_onboarded' });

  if (user.mentor_step === 6) {
    return res.json({ ...startExercise(user), user: pu, dial: user.dial, demoMode: demoMode(),
      silenceEndMs: config.behaviour.silenceEndMs });
  }
  calls.closeOpen(user.id);
  const call = calls.create(user.id);
  // Kiki speaks first: an LLM greeting (using what she remembers), or the demo script's opener.
  const first = await greeting({ user, pair: pu.pair, callId: call.id, dial: user.dial });
  const msg = messages.add({ userId: user.id, callId: call.id, role: 'kiki', text: first.reply, kind: 'call', meta: { recasts: [] } });

  res.json({
    callId: call.id,
    startedAt: call.started_at,
    user: pu,
    dial: user.dial,
    kiki: { id: msg.id, text: msg.text, recasts: [] },
    // Scripted call (no LLM key): the screen shows what to say next.
    demoMode: demoMode(),
    suggestion: demoMode() ? first.suggest : null,
    llmError: first.llmError || null,
    maxCallSeconds: user.mentor_step ? 300 : config.behaviour.maxCallSeconds,
    silenceEndMs: config.behaviour.silenceEndMs,
  });
}));

// End a call: close it, update the dial, and post the recap card (or a plain
// "Voice call" entry if nothing was said) in the chat.
router.post('/end', (req, res) => {
  const user = users.get(req.body?.userId);
  if (!user) return res.status(404).json({ error: 'user_not_found' });
  const call = ownCall(user, req.body?.callId);
  if (!call) return res.status(404).json({ error: 'call_not_found' });

  const alreadyEnded = Boolean(call.ended_at);
  if (user.mentor_step === 6) capEnd(call);
  const ended = calls.end(call.id);
  forgetCall(call.id);
  const durationSec = Math.max(0, Math.round((Date.parse(ended.ended_at) - Date.parse(ended.started_at)) / 1000));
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

  res.json({ durationSec, recap, messages: log ? [log] : [], user: publicUser(users.get(user.id)) });
});

export default router;
