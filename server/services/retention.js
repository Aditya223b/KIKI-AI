// Transcript retention (DRAFT number: transcriptDays in policies.json). Once a day, the words of
// calls and chats older than that are deleted: messages (and the search index and quoted context
// built from them) and the cached replies of old calls. What a learner keeps: call summaries
// (recaps), scores, the memory map, minutes and payments.
import { db } from '../db.js';
import { rules } from './policy.js';
import './context.js'; // the search index and quoted context are deleted with their messages
import './mentorCall.js';

export const purgeTranscripts = db.transaction((now = Date.now()) => {
  const cutoff = new Date(now - rules.transcriptMs).toISOString();
  const turns = db
    .prepare('DELETE FROM mentor_turns WHERE call_id IN (SELECT id FROM calls WHERE started_at<? AND ended_at IS NOT NULL)')
    .run(cutoff).changes;
  const messages = db.prepare('DELETE FROM messages WHERE created_at<?').run(cutoff).changes;
  return { cutoff, messages, turns };
});

export function startRetention() {
  const run = () => {
    try {
      purgeTranscripts();
    } catch {
      console.warn('[retention] transcript clean-up delayed');
    }
  };
  setTimeout(run, 30000).unref();
  setInterval(run, 86400000).unref();
}
