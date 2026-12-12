import crypto from 'node:crypto';
import { Router } from 'express';
import { users, messages } from '../db.js';
import { INTRO } from '../services/firstRun.js';
import { publicUser } from '../services/userView.js';
import { nextDayMessage } from '../services/brain.js';
import { PAIRS } from '../services/languages.js';
import { DIAL_START } from '../services/dial.js';
import { recordSource } from '../services/source.js';

const router = Router();
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id);

// A new user: Kiki introduces herself in two short voice notes and asks their name.
export function createWithGreeting(id) {
  users.create(id);
  users.update(id, { onboarding_step: 'name' });
  for (const text of INTRO) messages.add({ userId: id, role: 'kiki', text, meta: { voice: true } });
  return users.get(id);
}

function payload(id) {
  return { user: publicUser(users.get(id)), messages: messages.listChat(id) };
}

// POST /api/user { id? } → get-or-create. The browser keeps the id in localStorage.
router.post('/', (req, res) => {
  let { id } = req.body || {};
  if (id != null && !validId(id)) return res.status(400).json({ error: 'bad_user_id' });
  id = id || crypto.randomUUID();
  if (!users.get(id)) createWithGreeting(id);
  res.json(payload(id));
});

// POST /api/user/source { id, code } → first-touch attribution from WhatsApp's "Hi Kiki · CODE".
// Only the private API serves this; the public learner site does not allow it.
router.post('/source', (req, res) => {
  const { id, code } = req.body || {};
  if (!validId(id) || !users.get(id)) return res.status(404).json({ error: 'not_found' });
  res.json(recordSource(id, code));
});

// GET /api/user/:id → { user, messages }
router.get('/:id', (req, res) => {
  if (!validId(req.params.id) || !users.get(req.params.id)) return res.status(404).json({ error: 'not_found' });
  res.json(payload(req.params.id));
});

// POST /api/user/reset { id } → wipe this user's data and start onboarding again.
router.post('/reset', (req, res) => {
  const { id } = req.body || {};
  if (!validId(id)) return res.status(400).json({ error: 'bad_user_id' });
  users.deleteAll(id);
  createWithGreeting(id);
  res.json(payload(id));
});

// POST /api/user/settings { id, pair?, callTime? } (Settings screen). Changing the language
// being learned restarts the dial at 20%; "My words" then shows that language's words.
router.post('/settings', (req, res) => {
  const { id, pair, callTime, name, goal } = req.body || {};
  const user = validId(id) ? users.get(id) : null;
  if (!user) return res.status(404).json({ error: 'user_not_found' });
  const fields = {};
  if (pair !== undefined) {
    if (!PAIRS[pair]) return res.status(400).json({ error: 'bad_pair' });
    fields.mother_tongue = PAIRS[pair].mother;
    fields.target_lang = PAIRS[pair].target;
    if (PAIRS[pair].target !== user.target_lang) fields.dial = DIAL_START;
    if (user.goal) fields.onboarded = 1;
  }
  if (callTime !== undefined) {
    if (callTime !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(callTime)) return res.status(400).json({ error: 'bad_time' });
    fields.call_time = callTime || null;
  }
  if (name !== undefined) fields.name = String(name).trim().slice(0, 30) || null;
  if (goal !== undefined) fields.goal = String(goal).trim().slice(0, 120) || null;
  users.update(id, fields);
  res.json({ user: publicUser(users.get(id)) });
});

// POST /api/user/next-day { id, scheduled? }: Kiki reaches out first, opening with something she
// remembers, and asks "Call karein?" (the screen also rings). "Simulate next day" adds a day
// separator; scheduled: true is the daily call time arriving while the app is open.
router.post('/next-day', async (req, res, next) => {
  try {
    const { id, scheduled } = req.body || {};
    const user = validId(id) ? users.get(id) : null;
    if (!user) return res.status(404).json({ error: 'user_not_found' });
    const pu = publicUser(user);
    if (!pu.pair) return res.status(409).json({ error: 'not_onboarded' });
    const out = [];
    if (!scheduled) out.push(messages.add({ userId: id, role: 'kiki', text: 'Next day', kind: 'system', meta: { daySeparator: 'Next day' } }));
    const old = messages.pendingOffer(id);
    if (old) messages.setMeta(old.id, { answered: 'superseded' });
    const text = await nextDayMessage(user, pu.pair);
    out.push(messages.add({ userId: id, role: 'kiki', text, meta: { voice: true, offer: 'call', answered: null } }));
    res.json({ user: pu, messages: out });
  } catch (e) {
    next(e);
  }
});

export default router;
