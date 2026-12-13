import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiki-memory-'));
Object.assign(process.env, {
  DATA_DIR: dir,
  ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '', SARVAM_API_KEY: '', ELEVENLABS_API_KEY: '',
});
const { default: mentor } = await import('../routes/mentor.js');
const { default: mapRouter } = await import('../routes/map.js');
const { db, users, messages } = await import('../db.js');
const mem = await import('../services/learnerMemory.js');
const { startExercise, exerciseTurn } = await import('../services/mentorCall.js');
const { finishCall } = await import('../services/finishCall.js');

const DAY1 = '2026-12-12T06:00:00.000Z'; // 11:30 IST, 12 Dec
const DAY2 = '2026-12-13T06:00:00.000Z';

function learner(id) {
  users.create(id);
  db.prepare(
    "UPDATE users SET mentor_step=6, target_lang='English', comfort_language='English', goal_text='Get a job in an IT company', goal_category='job', deadline_date='2026-12-20' WHERE id=?",
  ).run(id);
  return users.get(id);
}
// An ended English-coaching call with learner turns and a recap.
function endedCall(userId, { at = DAY1, lines = ['I work in a call centre in Pune'], phrases = [] } = {}) {
  const end = new Date(Date.parse(at) + 240000).toISOString();
  const id = db.prepare('INSERT INTO calls (user_id, started_at, ended_at) VALUES (?, ?, ?)').run(userId, at, end).lastInsertRowid;
  messages.add({ userId, callId: id, role: 'kiki', kind: 'call', text: 'What do you do at work?' });
  for (const text of lines) {
    messages.add({ userId, callId: id, role: 'user', kind: 'call', text });
    messages.add({ userId, callId: id, role: 'kiki', kind: 'call', text: 'Nice. Your turn.' });
  }
  db.prepare('INSERT INTO recaps (call_id, phrases_json, created_at) VALUES (?, ?, ?)').run(id, JSON.stringify({ callId: id, phrases }), end);
  return Number(id);
}
const phraseRow = (userId, phrase) => db.prepare('SELECT * FROM learner_phrases WHERE user_id=? AND phrase=?').get(userId, phrase);
const extraction = {
  facts: [{ fact: 'Has a sister called Meena', category: 'people', about: 'Meena' }],
  topics: ['Cricket'],
  phrases: [{ phrase: 'I took the lead on', learner_said_it: true }],
  patterns: [{ kind: 'tense', said: 'I am working here since 2022', better: 'I have been working here since 2022' }],
  moment: 'HR interview at Infosys on Friday',
  moment_date: '2026-12-18',
};
const fixed = (json) => async () => json;

test('a phrase used 3 times on one day stays learning; 3 times across 2 days it is owned', async () => {
  // The rule itself.
  let r = null;
  for (let i = 0; i < 3; i++) {
    const next = mem.mergePhrase(r, { said: true, day: '2026-12-12' });
    r = { ...next, days: JSON.stringify(next.days) };
  }
  assert.equal(r.uses, 3);
  assert.equal(r.status, 'learning');
  const owned = mem.mergePhrase(r, { said: true, day: '2026-12-13' });
  assert.equal(owned.status, 'owned');
  assert.equal(mem.mergePhrase({ ...owned, days: '[]', uses: 0 }, { said: false, day: '2026-12-14' }).status, 'owned', 'never downgraded');

  // Through real calls: three calls on 12 Dec, then the third use moves to a second day.
  const a = learner('phrase-a');
  const phrase = 'I am responsible for customer calls';
  for (let i = 0; i < 3; i++) await mem.processCall(endedCall(a.id, { at: DAY1, phrases: [phrase] }), { extract: fixed({}) });
  assert.equal(phraseRow(a.id, phrase).uses, 3);
  assert.equal(phraseRow(a.id, phrase).status, 'learning');

  const b = learner('phrase-b');
  await mem.processCall(endedCall(b.id, { at: DAY1, phrases: [phrase + '.'] }), { extract: fixed({}) });
  await mem.processCall(endedCall(b.id, { at: DAY1, phrases: [phrase] }), { extract: fixed({}) });
  await mem.processCall(endedCall(b.id, { at: DAY2, phrases: [phrase.toUpperCase()] }), { extract: fixed({}) });
  const row2 = phraseRow(b.id, phrase);
  assert.equal(row2.uses, 3);
  assert.deepEqual(JSON.parse(row2.days), ['2026-12-12', '2026-12-13']);
  assert.equal(row2.status, 'owned');
  assert.equal(db.prepare('SELECT count(*) n FROM learner_phrases WHERE user_id=?').get(b.id).n, 1, 'case and full stop do not split a phrase');
});

test('running the job twice on the same call does not double-count anything', async () => {
  const u = learner('twice');
  const callId = endedCall(u.id, { lines: ['My sister Meena is getting married', 'I took the lead on the project'], phrases: ['I took the lead on'] });
  assert.equal(await mem.processCall(callId, { extract: fixed(extraction) }), true);
  assert.equal(await mem.processCall(callId, { extract: fixed(extraction) }), false);
  await Promise.all([mem.processCall(callId, { extract: fixed(extraction) }), mem.processBacklog({ extract: fixed(extraction) })]);
  assert.equal(db.prepare('SELECT count(*) n FROM memory_facts WHERE user_id=?').get(u.id).n, 2); // sister + Cricket
  assert.equal(phraseRow(u.id, 'I took the lead on').uses, 1);
  assert.equal(db.prepare('SELECT count FROM learner_patterns WHERE user_id=?').get(u.id).count, 1);
  assert.ok(db.prepare('SELECT memory_processed_at FROM calls WHERE id=?').get(callId).memory_processed_at);
  assert.equal(users.get(u.id).moment_text, 'HR interview at Infosys on Friday');

  // Patterns: a later call repeats the error (count 2), then two calls with the better form fix it.
  await mem.processCall(endedCall(u.id, { at: DAY2 }), { extract: fixed({ patterns: extraction.patterns }) });
  assert.equal(db.prepare('SELECT count FROM learner_patterns WHERE user_id=?').get(u.id).count, 2);
  for (let i = 0; i < 2; i++)
    await mem.processCall(endedCall(u.id, { at: DAY2, lines: ['I have been working here since 2022.'] }), { extract: fixed({}) });
  assert.equal(db.prepare('SELECT status FROM learner_patterns WHERE user_id=?').get(u.id).status, 'fixed');

  // An earlier-dated moment does not replace a later one; a later one does.
  await mem.processCall(endedCall(u.id, { at: DAY2 }), { extract: fixed({ moment: 'Mock test', moment_date: '2026-12-15' }) });
  assert.equal(users.get(u.id).moment_text, 'HR interview at Infosys on Friday');
  await mem.processCall(endedCall(u.id, { at: DAY2 }), { extract: fixed({ moment: 'Final round at TCS', moment_date: '2026-12-22' }) });
  assert.equal(users.get(u.id).moment_text, 'Final round at TCS');
});

test('the blocklist drops facts about a health condition or religion', async () => {
  assert.equal(mem.isSensitive('Has diabetes'), true);
  assert.equal(mem.isSensitive('Goes to the temple every Sunday'), true);
  assert.equal(mem.isSensitive('Works in operations at a bank'), false);
  const u = learner('blocklist');
  await mem.processCall(endedCall(u.id), {
    extract: fixed({
      facts: [
        { fact: 'Has diabetes and takes medicine', category: 'about_me', about: 'Health' },
        { fact: 'Is a Hindu and prays daily', category: 'about_me', about: 'Religion' },
        { fact: 'Earns 25,000 rupees a month', category: 'work_study', about: 'Salary' },
        { fact: 'Works in a Pune call centre', category: 'work_study', about: 'Job' },
      ],
      topics: ['Politics', 'Cricket'],
    }),
  });
  const facts = db.prepare('SELECT fact FROM memory_facts WHERE user_id=? ORDER BY id').all(u.id).map((f) => f.fact);
  assert.deepEqual(facts, ['Works in a Pune call centre', 'Cricket']);
});

test('an LLM failure falls back to recap phrases and the hang-up still succeeds', async () => {
  // Explicit failure.
  const u = learner('llm-fails');
  const callId = endedCall(u.id, { lines: ['My sister lives in Delhi'], phrases: ['I help my team every day'] });
  await mem.processCall(callId, { extract: async () => { throw new Error('quota'); } });
  assert.equal(phraseRow(u.id, 'I help my team every day').status, 'learning');
  assert.equal(phraseRow(u.id, 'I help my team every day').uses, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM memory_facts WHERE user_id=?').get(u.id).n, 0);

  // A real call with no LLM key: the hang-up returns, then the job files the practised line.
  const v = learner('real-call');
  const started = startExercise(v);
  const call = db.prepare('SELECT * FROM calls WHERE id=?').get(started.callId);
  await exerciseTurn(v, call, { text: 'I work in a shop', requestId: 'r1' });
  await exerciseTurn(v, call, { text: 'I work in a shop', requestId: 'r2' });
  const result = finishCall(users.get(v.id), call);
  assert.ok(result.durationSec >= 0);
  assert.ok(db.prepare('SELECT ended_at FROM calls WHERE id=?').get(call.id).ended_at);
  for (let i = 0; i < 50 && !db.prepare('SELECT memory_processed_at p FROM calls WHERE id=?').get(call.id).p; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.ok(db.prepare('SELECT memory_processed_at p FROM calls WHERE id=?').get(call.id).p, 'the job ran after hang-up');
  assert.equal(phraseRow(v.id, 'I work in a shop').status, 'learning');
  assert.equal(phraseRow(v.id, 'I work in a shop').uses, 1);
});

test('learner A cannot read, edit or delete learner B’s items, and /api/map needs a login', async (t) => {
  const app = express().use('/mentor-api', mentor).use('/api/map', mapRouter);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise((r) => server.close(r)));
  const url = 'http://127.0.0.1:' + server.address().port;
  const begin = async () => {
    const r = await fetch(url + '/mentor-api/begin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ adult: true }) });
    return { cookie: r.headers.get('set-cookie').split(';')[0], id: (await r.json()).user.id };
  };
  const [A, B] = [await begin(), await begin()];
  for (const p of [A, B]) db.prepare("UPDATE users SET mentor_step=6, goal_text='Interview' WHERE id=?").run(p.id);
  await mem.processCall(endedCall(B.id, { phrases: ['I took the lead on'] }), { extract: fixed(extraction) });
  const req = (p, route, init = {}) => fetch(url + route, { ...init, headers: { cookie: p.cookie, 'content-type': 'application/json', ...(init.headers || {}) } });

  const mapB = await (await req(B, '/mentor-api/memory')).json();
  assert.equal(mapB.world[0].fact, 'Has a sister called Meena');
  assert.equal(mapB.world[0].fromCall, '2026-12-12');
  assert.equal(mapB.learning[0].phrase, 'I took the lead on');
  assert.equal(mapB.patterns.length, 1);
  assert.equal(mapB.topics[0].fact, 'Cricket');
  assert.equal(mapB.goal.moment, 'HR interview at Infosys on Friday');
  const factId = mapB.world[0].id;

  const mapA = await (await req(A, '/mentor-api/memory?userId=' + B.id)).json();
  assert.deepEqual([mapA.world, mapA.learning, mapA.patterns, mapA.topics].map((l) => l.length), [0, 0, 0, 0]);
  assert.equal((await req(A, '/mentor-api/memory/fact/' + factId, { method: 'PATCH', body: JSON.stringify({ text: 'Hacked' }) })).status, 404);
  for (const [kind, id] of [['fact', factId], ['phrase', mapB.learning[0].id], ['pattern', mapB.patterns[0].id]])
    assert.equal((await req(A, `/mentor-api/memory/${kind}/${id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await fetch(url + '/mentor-api/memory')).status, 401);
  assert.equal((await fetch(url + '/api/map?userId=' + B.id)).status, 401);

  // B edits and deletes their own items; a deleted fact never comes back.
  assert.equal((await req(B, '/mentor-api/memory/fact/' + factId, { method: 'PATCH', body: JSON.stringify({ text: 'x'.repeat(161) }) })).status, 422);
  assert.equal((await req(B, '/mentor-api/memory/fact/' + factId, { method: 'PATCH', body: JSON.stringify({ text: 'Has an older sister called Meena' }) })).status, 204);
  assert.equal((await req(B, '/mentor-api/memory/fact/' + factId, { method: 'DELETE' })).status, 204);
  await mem.processCall(endedCall(B.id, { at: DAY2 }), { extract: fixed({ facts: [{ fact: 'Has an older sister called Meena', category: 'people', about: 'Meena' }] }) });
  const after = await (await req(B, '/mentor-api/memory')).json();
  assert.equal(after.world.length, 0);
  assert.equal(after.learning[0].phrase, 'I took the lead on', 'A’s attempts changed nothing');

  const exported = await req(B, '/mentor-api/memory/export');
  assert.match(exported.headers.get('content-disposition'), /attachment/);
  assert.equal((await exported.json()).learning[0].phrase, 'I took the lead on');
});

test('memoryContext returns at most 10 items and opens the next call with them', async () => {
  const u = learner('context');
  for (let i = 0; i < 6; i++)
    await mem.processCall(endedCall(u.id, { lines: ['Talking about my life ' + i] }), {
      extract: fixed({
        facts: [1, 2, 3, 4, 5].map((n) => ({ fact: `Fact ${i}-${n} about Meena`, category: 'people', about: 'Meena' })),
        topics: ['Cricket ' + i, 'Food ' + i],
        phrases: [1, 2, 3].map((n) => ({ phrase: `practice phrase ${i} ${n}`, learner_said_it: false })),
        patterns: [1, 2].map((n) => ({ kind: 'tense', said: `wrong ${i} ${n}`, better: `right ${i} ${n}` })),
        moment: 'HR interview at Infosys on Friday',
        moment_date: '2026-12-18',
      }),
    });
  const ctx = mem.memoryContext(u.id);
  assert.ok(ctx.length <= 10);
  assert.deepEqual(
    Object.fromEntries(['goal', 'moment', 'fact', 'phrase', 'pattern', 'topic'].map((k) => [k, ctx.filter((c) => c.type === k).length])),
    { goal: 1, moment: 1, fact: 3, phrase: 2, pattern: 2, topic: 1 },
  );
  const opener = startExercise(users.get(u.id)).kiki.text;
  assert.match(opener, /Last time you told me about Meena/);
  assert.match(opener, /Today, try to use “practice phrase 0 1”/);
});

test('later practice retrieves relevant learner-owned records, updates on deletion and promotion',async()=>{
  const {practiceContext}=await import('../services/practiceContext.js');
  const u=learner('graph-review'),other=learner('graph-isolation');
  for(const topic of ['Pottery','Cricket']){
    await mem.processCall(endedCall(u.id,{lines:['I love '+topic]}),{extract:fixed({topics:[topic]})});
  }
  await mem.processCall(endedCall(other.id),{extract:fixed({topics:['Basketball']})});
  for(const at of [DAY1,DAY1,DAY2]){
    await mem.processCall(endedCall(u.id,{at,lines:['I took the lead on'],phrases:['I took the lead on']}),{extract:fixed({})});
  }
  assert.equal(practiceContext(u.id,'Back to pottery').personal.text,'Pottery');
  assert.equal(practiceContext(u.id).phrase,null);
  const map=mem.memoryView(u.id);
  assert.equal(map.owned[0].practiceDays.length,2);
  assert.ok(map.owned[0].sourceCall);
  const pottery=map.topics.find(t=>t.fact==='Pottery');
  mem.forgetItem(u.id,'fact',pottery.id);
  assert.equal(practiceContext(u.id,'Pottery and basketball').personal.text,'Cricket');
});
