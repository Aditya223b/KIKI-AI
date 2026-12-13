// After a browser call, Kiki follows up on WhatsApp with the progress card (as text),
// the plan link and the checkout link. Messages wait in wa_outbox until the WhatsApp
// worker claims them (see /internal/enrollment/outbox in routes/enrollment.js).
import { db, users } from '../db.js';
import { onCallFinished } from './finishCall.js';
import { latestProgress } from './mentorPlan.js';
import { allowance, minutesLeft } from './minutesBank.js';
import { link } from './callLink.js';
import { logOutbound } from './messaging.js';

db.exec(`CREATE TABLE IF NOT EXISTS wa_outbox (
  id INTEGER PRIMARY KEY, learner TEXT NOT NULL, payload TEXT NOT NULL,
  available INTEGER NOT NULL, expires INTEGER NOT NULL, lease TEXT
)`);

const minutes = (s) => (s < 60 ? s + ' sec' : Math.floor(s / 60) + ' min' + (s % 60 ? ' ' + (s % 60) + ' sec' : ''));

// The follow-up for one learner, as WhatsApp replies ({ text }). Links are placeholders that
// get fresh tokens when the worker claims the message.
export function followUp(user) {
  const card = latestProgress(user);
  if (!card) return [];
  const bank = allowance(user);
  const lines = ['📊 Your call: ' + minutes(card.seconds)];
  if (card.phrases.length) lines.push('You said: ' + card.phrases.map((p) => '“' + p + '”').join(', '));
  else lines.push('No spoken phrase was recorded this time. Speak your lines aloud next time to earn them.');
  if (card.newPhrase) lines.push('New phrase: “' + card.newPhrase + '”');
  if (card.dial) lines.push('English dial: ' + card.dial.before + '% → ' + card.dial.after + '%');
  lines.push((bank.mode === 'trial' ? 'Free trial: ' + bank.trialCallsLeft + ' call(s) left · ' : '') + minutesLeft(user).minutes + ' practice minutes left');
  const replies = [{ text: lines.join('\n') }, { text: '📊 Your dashboard (scores, plan, minutes): ' + link('me') }];
  const exhausted = bank.reason && bank.reason !== 'daily_cap';
  replies.push({ text: exhausted ? 'You’ve used your practice minutes. Here’s how to keep practising: ' + link('me', '#plans') : '💳 Plans and minutes: ' + link('pay', card.planUrl) });
  if (!bank.reason) replies.push({ text: 'Next practice? Tap to talk to me 📞 ' + link('wacall') });
  return replies;
}

export function queueFollowUp(user) {
  // Verified learners receive their recap through the signup worker's phone outbox.
  if (db.prepare('SELECT 1 FROM wa_journey WHERE learner=?').get(user.id)) return 0;
  if (!db.prepare('SELECT 1 FROM wa_learners WHERE learner=?').get(user.id)) return 0;
  const now = Date.now();
  const add = db.prepare('INSERT INTO wa_outbox(learner,payload,available,expires) VALUES (?,?,?,?)');
  const replies = followUp(users.get(user.id));
  for (const reply of replies) add.run(user.id, JSON.stringify(reply), now, now + 86400000);
  if (replies.length) logOutbound(user.id, 'recap', 'after_call', { now });
  return replies.length;
}

onCallFinished((user) => queueFollowUp(user));
