import { randomBytes } from 'node:crypto';
import { db, users, words } from '../db.js';
import { finishExpired } from './finishCall.js';
import { allowance } from './minutesBank.js';
import { config } from '../config.js';
import { generateJSON } from './llm.js';
// Per-call scores (fluency, grammar, …) are part of the post-call analysis; see callScores.js.
export { scoreCall, validateScores } from './callScores.js';

db.exec(`CREATE TABLE IF NOT EXISTS plans (
  user_id TEXT PRIMARY KEY REFERENCES users(id), page_token TEXT NOT NULL UNIQUE,
  json TEXT, created_at TEXT NOT NULL
)`);

const tracks = {
  job: [
    'Introduce yourself',
    'Describe a responsibility at work',
    'Explain a problem you solved',
    'Practise an interview',
    'Rehearse your interview introduction',
  ],
  study: [
    'Introduce your favourite subject',
    'Describe a recent lesson',
    'Explain an opinion with an example',
    'Try an IELTS speaking prompt',
    'Rehearse your speaking exam',
  ],
  abroad: [
    'Introduce yourself to a neighbour',
    'Ask about a room',
    'Ask for directions',
    'Explain a problem at the airport',
    'Rehearse asking for help on arrival',
  ],
  personal: [
    'Talk about your day',
    'Describe someone in your family',
    'Tell a story about yesterday',
    'Ask a friend a follow-up question',
    'Practise a conversation about your week',
  ],
};
const dayMs = 86400000;
const dateInIndia = (timestamp) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(timestamp));
const daysBetween = (first, last) =>
  Math.round((Date.parse(last) - Date.parse(first)) / dayMs);

export function templateFor(user, start) {
  const titles = tracks[user.goal_category] || tracks.personal;
  const length = Math.max(
    1,
    user.deadline_date
      ? daysBetween(start, user.deadline_date)
      : user.plan_length_days || 7,
  );
  const count = Math.min(length, titles.length);
  const milestones = Array.from({ length: count }, (_, index) => {
    const ratio = count === 1 ? 1 : index / (count - 1);
    return {
      day: 1 + Math.round((length - 1) * ratio),
      title: titles[Math.round(ratio * (titles.length - 1))],
    };
  });
  return {
    summary: user.goal_text,
    recommendedMinutes: user.preferred_minutes || 10,
    milestones,
  };
}

const completedCalls =
  db.prepare(`SELECT c.id,c.started_at,c.ended_at,r.phrases_json
  FROM calls c JOIN mentor_calls m ON m.call_id=c.id LEFT JOIN recaps r ON r.call_id=c.id
  WHERE c.user_id=? AND c.ended_at IS NOT NULL ORDER BY c.id DESC`);
function card(row) {
  const recap = row.phrases_json ? JSON.parse(row.phrases_json) : null;
  return {
    date: dateInIndia(row.ended_at),
    seconds: Math.max(
      0,
      Math.round(
        (Date.parse(row.ended_at) - Date.parse(row.started_at)) / 1000,
      ),
    ),
    phrases: recap?.phrases || [],
    newPhrase: recap?.unlocked?.[0] || null,
    dial: recap ? { before: recap.dial.before, after: recap.dial.after } : null,
  };
}

// Create links lazily so learners with calls from earlier releases also get a plan.
export function latestProgress(user) {
  finishExpired(user);
  const latest = completedCalls.get(user.id);
  if (!latest) return null;
  const lookup = db.prepare('SELECT page_token FROM plans WHERE user_id=?');
  let plan = lookup.get(user.id);
  if (!plan) {
    db.prepare(
      `INSERT OR IGNORE INTO plans(user_id,page_token,created_at)
      SELECT c.user_id,?,c.started_at FROM calls c JOIN mentor_calls m ON m.call_id=c.id
      WHERE c.user_id=? AND c.ended_at IS NOT NULL ORDER BY c.id LIMIT 1`,
    ).run(randomBytes(24).toString('hex'), user.id);
    plan = lookup.get(user.id);
  }
  return { ...card(latest), planUrl: '/u/' + plan.page_token };
}

const stringField = { type: 'string', minLength: 1, maxLength: 120 };
const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'titles', 'recommendedMinutes'],
  properties: {
    summary: stringField,
    titles: { type: 'array', items: stringField },
    recommendedMinutes: { type: 'integer', minimum: 5, maximum: 15 },
  },
};
export function personalize(base, json) {
  const safe = (text) =>
    typeof text === 'string' &&
    text.trim().length > 0 &&
    text.length <= 120 &&
    !/[<>]/.test(text);
  if (
    !json ||
    Object.keys(json).some((key) => !Object.hasOwn(schema.properties, key)) ||
    !safe(json.summary) ||
    !Array.isArray(json.titles) ||
    json.titles.length !== base.milestones.length ||
    !json.titles.every(safe) ||
    !Number.isInteger(json.recommendedMinutes) ||
    json.recommendedMinutes < 5 ||
    json.recommendedMinutes > 15
  )
    return base;
  return {
    summary: json.summary,
    recommendedMinutes: json.recommendedMinutes,
    milestones: base.milestones.map((m, i) => ({
      ...m,
      title: json.titles[i],
    })),
  };
}
const pending = new Map();
async function generatePlan(row, user) {
  const base = templateFor(user, dateInIndia(row.created_at));
  let plan = base;
  if (config.llm.enabled) {
    let timer;
    try {
      const response = await Promise.race([
        generateJSON({
          system:
            'Personalise this English practice timeline in plain English. Preserve its goal, order, and number of milestones. Respect the learner’s time budget. Return only JSON matching the schema.',
          messages: [{ role: 'user', text: JSON.stringify(base) }],
          schema,
          purpose: 'mentor plan',
          maxTokens: 450,
        }),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), 2200);
        }),
      ]);
      plan = personalize(base, response?.json);
    } catch {
      /* The saved template is a complete plan. */
    } finally {
      clearTimeout(timer);
    }
  }
  db.prepare('UPDATE plans SET json=? WHERE user_id=? AND json IS NULL').run(
    JSON.stringify(plan),
    user.id,
  );
  return JSON.parse(
    db.prepare('SELECT json FROM plans WHERE user_id=?').get(user.id).json,
  );
}

export async function readPlan(token) {
  if (!/^[a-f0-9]{48}$/.test(token)) return null;
  const row = db.prepare('SELECT * FROM plans WHERE page_token=?').get(token);
  if (!row) return null;
  const user = users.get(row.user_id);
  let plan;
  if (row.json) plan = JSON.parse(row.json);
  else {
    if (!pending.has(token))
      pending.set(
        token,
        generatePlan(row, user).finally(() => pending.delete(token)),
      );
    plan = await pending.get(token);
  }
  finishExpired(user);
  const history = completedCalls.all(user.id).map(card);
  const start = dateInIndia(row.created_at);
  const spokenDays = new Set(
    history
      .filter((c) => c.phrases.length)
      .map((c) => daysBetween(start, c.date) + 1),
  );
  return {
    allowance: allowance(user),
    goal: user.goal_text,
    category: user.goal_category,
    deadline: user.deadline_date,
    daysLeft: user.deadline_date
      ? daysBetween(dateInIndia(Date.now()), user.deadline_date)
      : null,
    plan: {
      ...plan,
      milestones: plan.milestones.map((m) => ({
        ...m,
        practised: spokenDays.has(m.day),
      })),
    },
    calls: history.length,
    seconds: history.reduce((total, c) => total + c.seconds, 0),
    dial: user.dial,
    words: words
      .list(user.id)
      .filter((w) => w.status === 'can_say')
      .map((w) => w.word),
    history,
  };
}
