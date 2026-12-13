// Rules layer, part 7: data. Transcripts kept 90 days, "Download my data", "Delete my data"
// across every table (and the WhatsApp worker's), and the memory blocklist on every channel.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiki-rules-data-'));
Object.assign(process.env, {
  DATA_DIR: dir, KIKI_WORKER_TOKEN: 'data-test', LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'fixture-key',
  GEMINI_API_KEY: '', OPENAI_API_KEY: '', RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '',
});
const { default: mentor } = await import('../routes/mentor.js');
const { workerJobs } = await import('../routes/enrollment.js');
await import('../routes/checkout.js');
await import('../services/whatsappNotify.js');
await import('../services/whatsappMentor.js');
const { db, users, messages, memory } = await import('../db.js');
const { purgeTranscripts } = await import('../services/retention.js');
const { indexNext } = await import('../services/context.js');
const { grantMinutes } = await import('../services/minutesBank.js');
const { joinJourney } = await import('../services/whatsappJourney.js');
const { logSafety } = await import('../services/safety.js');
const { logOutbound } = await import('../services/messaging.js');
const { rules } = await import('../services/policy.js');

const app = express().use(express.json());
app.use('/internal/enrollment', workerJobs);
app.use('/mentor-api', mentor);
let server, base;
const network = global.fetch;
test.before(async () => {
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  global.fetch = network;
  await new Promise((r) => server.close(r));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const day = 86400000;
async function signIn() {
  const r = await network(base + '/mentor-api/begin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ adult: true }) });
  return { cookie: r.headers.get('set-cookie').split(';')[0], id: (await r.json()).user.id };
}
const as = (who, route, init = {}) => network(base + route, { ...init, headers: { cookie: who.cookie, ...(init.headers || {}) } });
function call(userId, startedAgo = 0) {
  const started = new Date(Date.now() - startedAgo);
  return db.prepare('INSERT INTO calls(user_id,started_at,ended_at) VALUES(?,?,?)').run(userId, started.toISOString(), new Date(started.getTime() + 120000).toISOString()).lastInsertRowid;
}

test(`transcripts older than ${rules.transcriptDays} days are deleted; summaries, scores, memory and minutes stay`, async () => {
  const id = 'retention';
  users.create(id);
  const oldCall = call(id, 91 * day), newCall = call(id, 89 * day);
  for (const [callId, ago] of [[oldCall, 91], [newCall, 89]]) {
    messages.add({ userId: id, role: 'user', kind: 'call', callId, text: `said ${ago} days ago` });
    db.prepare('UPDATE messages SET created_at=? WHERE text=?').run(new Date(Date.now() - ago * day).toISOString(), `said ${ago} days ago`);
    db.prepare('INSERT INTO recaps(call_id,phrases_json,created_at) VALUES(?,?,?)').run(callId, '[]', new Date().toISOString());
    db.prepare('INSERT INTO call_scores(call_id,user_id,fluency,grammar,vocabulary,pronunciation,confidence,created_at) VALUES(?,?,3,3,3,3,3,?)').run(callId, id, new Date().toISOString());
    db.prepare('INSERT INTO mentor_turns(call_id,request_id,response) VALUES(?,?,?)').run(callId, 'r' + ago, '{"text":"reply"}');
  }
  memory.add(id, ['Works as a nurse in Pune'], oldCall);
  const result = purgeTranscripts();
  assert.equal(result.messages, 1);
  const left = db.prepare('SELECT text FROM messages WHERE user_id=?').all(id).map((m) => m.text);
  assert.deepEqual(left, ['said 89 days ago']);
  assert.equal(db.prepare('SELECT count(*) n FROM mentor_turns WHERE call_id=?').get(oldCall).n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM mentor_turns WHERE call_id=?').get(newCall).n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM learner_transcripts WHERE learner_transcripts MATCH '\"91\"'").get().n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM recaps WHERE call_id IN (?,?)').get(oldCall, newCall).n, 2);
  assert.equal(db.prepare('SELECT count(*) n FROM call_scores WHERE user_id=?').get(id).n, 2);
  assert.equal(db.prepare('SELECT count(*) n FROM memory_facts WHERE user_id=?').get(id).n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM calls WHERE user_id=?').get(id).n, 2);
});

test('Download my data returns profile, memory map, scores, calls with minutes, and payments; only to the learner', async () => {
  assert.equal((await network(base + '/mentor-api/me/export')).status, 401);
  const me = await signIn();
  db.prepare("UPDATE users SET name='Asha',goal_category='job' WHERE id=?").run(me.id);
  const callId = call(me.id);
  db.prepare('INSERT INTO call_minutes(call_id,user_id,plan_id,seconds_limit,seconds_used,practice_day) VALUES(?,?,NULL,300,150,?)').run(callId, me.id, '2026-12-13');
  db.prepare('INSERT INTO call_scores(call_id,user_id,fluency,grammar,vocabulary,pronunciation,confidence,created_at) VALUES(?,?,4,3,3,2,4,?)').run(callId, me.id, new Date().toISOString());
  db.prepare("INSERT INTO payments(id,user_id,option,amount,minutes,ends_at,mode,status,created_at,paid_at) VALUES(?,?,'week',19900,70,?,'demo','paid',?,?)").run(randomUUID(), me.id, Date.now() + day, Date.now(), Date.now());
  memory.add(me.id, ['Has an interview at Infosys'], callId);
  const res = await as(me, '/mentor-api/me/export');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /attachment/);
  const data = await res.json();
  assert.equal(data.profile.name, 'Asha');
  assert.ok(data.memoryMap);
  assert.equal(data.scores.length, 1);
  assert.equal(data.calls[0].minutesUsed, 2.5);
  assert.ok(data.calls[0].startedAt);
  assert.equal(data.payments[0].rupees, 199);
  assert.ok(JSON.stringify(data.memoryMap).includes('Infosys'));
});

test('Delete my data leaves no row about the learner in any table, new ones included, and queues the worker delete', async () => {
  const me = await signIn();
  const phone = '+919876500001';
  db.exec('CREATE TABLE IF NOT EXISTS future_feature (id INTEGER PRIMARY KEY, user_id TEXT, note TEXT)');
  db.prepare('INSERT INTO future_feature(user_id,note) VALUES(?,?)').run(me.id, 'added later');
  db.prepare('INSERT INTO enrollments VALUES (?,?,?)').run(phone, me.id, Date.now());
  joinJourney(me.id);
  const callId = call(me.id);
  messages.add({ userId: me.id, role: 'user', kind: 'chat', text: 'I work at a bank in Delhi' });
  memory.add(me.id, ['Works at a bank'], callId);
  logSafety({ userId: me.id, callId, channel: 'call', kind: 'crisis' });
  logOutbound(me.id, 'reply', 'reply');
  db.prepare('INSERT INTO outbound_notes(phone,payload,type,available,expires) VALUES(?,?,?,?,?)').run(phone, 'hi', 'offer', Date.now(), Date.now() + day);
  db.prepare('INSERT INTO otp_locks(phone,wrong,since,locked_until) VALUES(?,?,?,?)').run(phone, 3, Date.now(), Date.now() + 1000);
  const pay = randomUUID();
  db.prepare("INSERT INTO payments(id,user_id,option,amount,minutes,ends_at,mode,status,created_at,paid_at,provider_ref) VALUES(?,?,'week',19900,70,?,'demo','paid',?,?,?)").run(pay, me.id, Date.now() + day, Date.now(), Date.now(), 'demo:' + pay);
  db.prepare('INSERT INTO payment_events(payment_id,order_id,at) VALUES(?,?,?)').run('demo:' + pay, pay, Date.now());
  grantMinutes(me.id, 70, Date.now() + day, 'checkout:' + pay, Date.now(), { minutesPerDay: 30 });

  assert.equal((await as(me, '/mentor-api/me', { method: 'DELETE' })).status, 204);

  // Scan every table, every column, for the learner's id or phone.
  const found = [];
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'learner_transcripts_%'").all()) {
    if (name === 'wa_forget') continue; // the worker's delete queue: checked below
    for (const row of db.prepare(`SELECT * FROM "${name}"`).all())
      if (Object.values(row).some((v) => typeof v === 'string' && (v.includes(me.id) || v.includes(phone)))) found.push(name);
  }
  assert.deepEqual([...new Set(found)], []);
  assert.equal(db.prepare('SELECT count(*) n FROM users WHERE id=?').get(me.id).n, 0);
  // The payment survives only as an anonymous row: amount, date, payment id.
  assert.equal(db.prepare('SELECT amount FROM payments_anonymised WHERE id=?').get(pay).amount, 19900);
  // The worker is asked to wipe its own rows (learner_chat, peer_alias, handled), then the id goes.
  const claim = await (await network(base + '/internal/enrollment/forget/claim', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer data-test' }, body: '{}' })).json();
  assert.equal(claim.job.learner, me.id);
  const done = await network(base + '/internal/enrollment/forget/done', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer data-test' }, body: JSON.stringify({ id: claim.job.id, lease: claim.job.lease }) });
  assert.equal(done.status, 204);
  assert.equal(db.prepare('SELECT count(*) n FROM wa_forget').get().n, 0);
});

test('the memory blocklist covers calls, WhatsApp and the context index', async () => {
  const id = 'blocklist';
  users.create(id);
  // memory.add is the one door for calls, WhatsApp and the web.
  memory.add(id, ['My salary is 40000 rupees', 'I take medicine for diabetes', 'I go to the mosque on Fridays', { fact: 'Lives with her sister', about: 'health' }, 'Loves cricket']);
  assert.deepEqual(db.prepare('SELECT fact FROM memory_facts WHERE user_id=?').all(id).map((f) => f.fact), ['Loves cricket']);

  // The context index (details quoted from chats and calls) drops sensitive items the model returns.
  messages.add({ userId: id, role: 'user', kind: 'chat', text: 'I earn 5 lakhs and I work in Pune as a teacher' });
  global.fetch = async () =>
    Response.json({
      content: [{ type: 'text', text: JSON.stringify({ items: [
        { slot: 'money.income', detail: 'Earns 5 lakhs', quote: 'I earn 5 lakhs' },
        { slot: 'work.role', detail: 'Teacher in Pune', quote: 'I work in Pune as a teacher' },
      ] }) }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  try {
    while (await indexNext()) { /* drain */ }
  } finally {
    global.fetch = network;
  }
  const details = db.prepare('SELECT d.slot FROM context_details d JOIN messages m ON m.id=d.message_id WHERE m.user_id=?').all(id).map((d) => d.slot);
  assert.deepEqual(details, ['work.role']);
});

test('no learner audio is written to disk: /stt, call transcription and WhatsApp voice notes stay in memory', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const writes = /writeFile|createWriteStream|mkdtemp|diskStorage|appendFile/;
  // The paths a learner's voice takes: the browser's /stt and call transcription, the speech-to-text
  // service, and the WhatsApp worker (download → transcribe).
  for (const file of ['server/routes/mentor.js', 'whatsapp/bridge.js', 'whatsapp/index.js', 'whatsapp/enrollment.js'])
    if (fs.existsSync(path.join(root, file))) assert.doesNotMatch(read(file), writes, file);
  // /stt reads the upload into memory (express.raw), never through a file.
  assert.match(read('server/routes/mentor.js'), /\['\/call\/:id\/transcribe','\/stt'\],express\.raw\(/);
});
