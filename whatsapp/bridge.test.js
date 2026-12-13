import test from 'node:test';
import assert from 'node:assert/strict';
import { learnerId, replyToNote, sendReplies } from './bridge.js';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deliverOutboxOnce } from './enrollment.js';

test('learner IDs are stable across restarts and separate across chats', () => {
  const a = learnerId('installation secret', '123@lid');
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.equal(a, learnerId('installation secret', '123@lid'));
  assert.notEqual(a, learnerId('installation secret', '456@lid'));
});

test('every message goes to the mentor journey and its replies come back unchanged', async () => {
  const replies = [{ clip: '/mentor-voice/1-both.m4a', text: 'Q1' }];
  const post = async (path, body) => {
    assert.equal(path, 'whatsapp/message');
    assert.deepEqual(body, { id: 'learner-1', text: 'Hindi', typed: false });
    return { replies };
  };
  assert.deepEqual(await replyToNote({ id: 'learner-1', text: 'Hindi', typed: false }, post), replies);
});

test('each reply is sent as a voice note (recorded clip, else TTS) and then its text', async () => {
  const sent = [];
  const deps = {
    clip: async p => Buffer.from('clip:' + p),
    post: async (path, body) => { assert.equal(path, 'tts'); return Buffer.from('tts:' + body.text); },
    encode: async b => Buffer.from('ogg:' + b),
  };
  await sendReplies(async p => sent.push(p), [
    { clip: '/mentor-voice/2-hi.m4a', text: 'Q2 text' },
    { speak: 'வணக்கம்', text: 'Q2 ta' },
    { text: 'link only' },
  ], deps);
  assert.deepEqual(sent.map(p => p.text ?? String(p.audio)), [
    'ogg:clip:/mentor-voice/2-hi.m4a', 'Q2 text', 'ogg:tts:வணக்கம்', 'Q2 ta', 'link only']);
  assert.ok(sent.filter(p => p.audio).every(p => p.ptt && p.mimetype === 'audio/ogg; codecs=opus'));
});

test('a voice note that cannot be made is skipped and the text still goes out', async () => {
  const sent = [];
  await sendReplies(async p => sent.push(p), [{ clip: '/x.m4a', text: 'Q3' }],
    { clip: async () => { throw new Error('offline'); } });
  assert.deepEqual(sent, [{ text: 'Q3' }]);
});

test('the voice worker sends mixed-language audio to Sarvam and reads its transcript', async t => {
  const {transcribe}=await import('./bridge.js');
  const prior=process.env.SARVAM_API_KEY;
  process.env.SARVAM_API_KEY='fixture-key';
  t.after(()=>{if(prior===undefined) delete process.env.SARVAM_API_KEY; else process.env.SARVAM_API_KEY=prior;});
  t.mock.method(globalThis,'fetch',async(url,request)=>{
    assert.equal(url,'https://api.sarvam.ai/speech-to-text');
    assert.equal(request.headers['api-subscription-key'],'fixture-key');
    assert.equal(request.body.get('mode'),'codemix');
    assert.equal(request.body.get('file').type, 'audio/ogg');
    assert.equal(await request.body.get('file').text(), 'fixture');
    return Response.json({transcript:'आज मेरा interview है।'});
  });
  assert.equal(await transcribe(Buffer.from('fixture'),'audio/ogg; codecs=opus',3),'आज मेरा interview है।');
});

test('"Hi Kiki · CODE" passes the entry code along; plain "Hi Kiki" and "Hi Priya" pass none', async () => {
  const seen = [];
  const post = async (_path, body) => { seen.push(body.code); return { replies: [] }; };
  for (const text of ['Hi Kiki · NIT2026', 'hi kiki NIT2026!', 'Hi Kiki, NIT 2026', 'Hello Kiki: speak26', 'Hi Kiki', 'Hi Priya']) {
    await replyToNote({ id: 'learner-1', text }, post);
  }
  assert.deepEqual(seen, ['NIT2026', 'NIT2026', 'NIT2026', 'speak26', undefined, undefined]);
});

// ---- The whole WhatsApp journey against a real Kiki server (no API keys: demo mode) ----

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server');
const noServer = !existsSync(path.join(serverDir, 'node_modules')) && 'server dependencies are not installed';

async function kikiServer(t) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'kiki-wa-test-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const env = { ...process.env, DATA_DIR: dataDir, PORT: String(port), KIKI_SIGNUP_PORT: String(port + 1),
    KIKI_SIGNUP_HOST: '127.0.0.1', KIKI_PUBLIC_ORIGIN: `http://127.0.0.1:${port + 1}`,
    KIKI_WORKER_TOKEN: 'test-worker-token', KIKI_LINK_SECRET: 'test-link-secret',
    GEMINI_API_KEY: '', SARVAM_API_KEY: '', NODE_ENV: 'test' };
  const child = spawn(process.execPath, ['index.js'], { cwd: serverDir, env, stdio: 'ignore' });
  t.after(() => { child.kill(); rmSync(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`, site = `http://127.0.0.1:${port + 1}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(site + '/mentor-api/session')).status) break; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  const post = async (p, body) => {
    // As bridge.api does: the private API needs the worker's token on /api/whatsapp.
    const r = await fetch(base + '/api/' + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-worker-token' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(p + ' HTTP ' + r.status);
    return r.json();
  };
  const worker = async (p, body) => {
    const r = await fetch(base + '/internal/enrollment/' + p, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-worker-token' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(p + ' HTTP ' + r.status);
    return r.status === 204 ? {} : r.json();
  };
  // A phone browser: keeps the cookie it is given.
  const browser = () => {
    let cookie = '';
    return async (p, body) => {
      const r = await fetch(site + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
      cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
      return [r.status, await r.json().catch(() => null)];
    };
  };
  return { post, worker, browser, env };
}

const say = (post, id, text, typed = true) => replyToNote({ id, text, typed }, post);
const texts = replies => replies.map(r => r.text).join('\n');
const tokenIn = s => /[?&]wa=([\w.-]+)/.exec(s)?.[1];

async function onboard(post, id, language = '1') {
  await say(post, id, 'Hi Kiki · NIT2026');
  await say(post, id, 'yes');
  for (const answer of [language, '1', '2', '2']) await say(post, id, answer);
  return say(post, id, 'skip');
}

test('a new learner is onboarded over WhatsApp with the five mentor questions', { skip: noServer }, async t => {
  const { post } = await kikiServer(t);
  const id = 'wa-learner-onboard-0001';
  const intro = await say(post, id, 'Hi Kiki · NIT2026');
  assert.match(texts(intro), /AI/);
  assert.match(texts(intro), /18/);
  assert.match(texts(await say(post, id, 'no')), /18/);
  const q1 = await say(post, id, 'yes');
  assert.equal(q1[0].clip, '/mentor-voice/1-both.m4a');
  assert.match(q1[0].text, /2 English/);
  const q2 = await say(post, id, 'Hindi', false); // a transcribed voice note
  assert.equal(q2[0].clip, '/mentor-voice/2-hi.m4a');
  const q3 = await say(post, id, '1');
  assert.equal(q3[0].clip, '/mentor-voice/3-hi.m4a');
  assert.equal((await say(post, id, '2'))[0].clip, '/mentor-voice/4-hi.m4a');
  assert.equal((await say(post, id, '2'))[0].clip, '/mentor-voice/5-hi.m4a');
  const done = texts(await say(post, id, 'skip'));
  assert.match(done, /Ready\? Tap to talk to me 📞 http:\/\/127\.0\.0\.1:\d+\/call\?wa=/);
  // Asking to talk later sends a fresh call link.
  assert.match(texts(await say(post, id, 'call')), /Tap to talk to me 📞 .*\/call\?wa=/);
});

test('a learner who goes quiet resumes on the same question', { skip: noServer }, async t => {
  const { post } = await kikiServer(t);
  const id = 'wa-learner-resume-0001';
  await say(post, id, 'Hi');
  await say(post, id, 'yes');
  await say(post, id, '2'); // English
  const q2 = await say(post, id, '3'); // study → Q3
  assert.equal(q2[0].clip, '/mentor-voice/3-en.m4a');
  // Hours later: a greeting (with or without a code) repeats Q3 instead of answering it.
  for (const hello of ['Hi Kiki', 'Hi Kiki · NIT2026', 'hello']) {
    assert.equal((await say(post, id, hello))[0].clip, '/mentor-voice/3-en.m4a');
  }
  // An answer it cannot read is asked again, still on Q3.
  const retry = await say(post, id, 'whenever');
  assert.equal(retry.at(-1).clip, '/mentor-voice/3-en.m4a');
  assert.equal((await say(post, id, '1'))[0].clip, '/mentor-voice/4-en.m4a');
});

test('a call link signs in only its own learner and expires', { skip: noServer }, async t => {
  const { post, browser, env } = await kikiServer(t);
  const linkA = tokenIn(texts(await onboard(post, 'wa-learner-iso-a-0001', '1')));
  const linkB = tokenIn(texts(await onboard(post, 'wa-learner-iso-b-0001', '2')));
  const phoneA = browser(), phoneB = browser();
  const [okA, a] = await phoneA('/mentor-api/link', { token: linkA });
  const [okB, b] = await phoneB('/mentor-api/link', { token: linkB });
  assert.equal(okA, 200); assert.equal(okB, 200);
  assert.equal(a.user.comfort_language, 'Hindi');
  assert.equal(b.user.comfort_language, 'English');
  assert.equal((await phoneA('/mentor-api/session'))[1].user.comfort_language, 'Hindi');
  // Tampered, swapped and expired tokens are refused and sign nobody in.
  const [, expiry, sig] = linkA.split('.');
  const otherBody = linkB.split('.')[0];
  process.env.DATA_DIR = env.DATA_DIR; process.env.KIKI_LINK_SECRET = env.KIKI_LINK_SECRET;
  const { makeCallToken } = await import('../server/services/callLink.js');
  const expired = makeCallToken('wa-learner-iso-a-0001', Date.now() - 2 * 60 * 60 * 1000);
  for (const bad of [linkA.slice(0, -2) + 'xx', [otherBody, expiry, sig].join('.'), expired, '', 'nonsense']) {
    const stranger = browser();
    const [status, res] = await stranger('/mentor-api/link', { token: bad });
    assert.equal(status, 401, bad);
    assert.equal(res.error, 'link_expired');
    assert.equal((await stranger('/mentor-api/session'))[1].step ?? 0, 0);
  }
});

test('after each call the progress card, plan link and payment link arrive on WhatsApp', { skip: noServer }, async t => {
  const { post, worker, browser } = await kikiServer(t);
  const id = 'wa-learner-call-0001';
  const phone = browser();
  await phone('/mentor-api/link', { token: tokenIn(texts(await onboard(post, id, '1'))) });
  const drain = async () => {
    const sent = [];
    while (await deliverOutboxOnce({ request: worker, jidFor: l => (l === id ? '91999@s.whatsapp.net' : null),
      send: async (jid, p) => sent.push([jid, p]) }));
    assert.ok(sent.every(([jid]) => jid === '91999@s.whatsapp.net'));
    return sent.map(([, p]) => p.text).join('\n');
  };
  assert.equal(await drain(), '');
  const call = async () => {
    const [, started] = await phone('/mentor-api/call/start', {});
    assert.ok(started.callId, JSON.stringify(started));
    await phone('/mentor-api/turn', { mode: 'call', callId: started.callId, text: 'Main dukaan mein kaam karta hoon', requestId: 'r' + Math.random() });
    await phone('/mentor-api/call/end', { callId: started.callId });
  };
  await call();
  const first = await drain();
  assert.match(first, /📊/);
  assert.match(first, /1 call\(s\) left/);
  assert.match(first, /📊 Your dashboard .*\/me\?wa=/);
  assert.match(first, /\/u\/[a-f0-9]{48}\/pay\?wa=/);
  assert.match(first, /Tap to talk to me 📞 .*\/call\?wa=/);
  // The plan and payment links sign in the same learner on a fresh phone.
  const fresh = browser();
  assert.equal((await fresh('/mentor-api/link', { token: tokenIn(/\/pay\?wa=[\w.-]+/.exec(first)[0]) }))[0], 200);
  // The second call uses up the free trial: no call link, the dashboard's plan card instead.
  await call();
  const second = await drain();
  assert.match(second, /keep practising: .*\/me\?wa=[\w.-]+#plans/);
  assert.doesNotMatch(second, /\/call\?wa=/);
  const ask = texts(await say(post, id, 'call'));
  assert.match(ask, /\/pay\?wa=/);
  assert.doesNotMatch(ask, /\/call\?wa=/);
});

test('a long voice note is cut into clips in memory: no audio file is written', async t => {
  const { transcribe, opus, wav } = await import('./bridge.js');
  const { readdirSync } = await import('node:fs');
  const prior = process.env.SARVAM_API_KEY;
  process.env.SARVAM_API_KEY = 'fixture-key';
  t.after(() => { if (prior === undefined) delete process.env.SARVAM_API_KEY; else process.env.SARVAM_API_KEY = prior; });
  // 60 s of a quiet tone, encoded as WhatsApp sends it (Ogg Opus).
  const pcm = Buffer.alloc(60 * 16000 * 2);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(2000 * Math.sin(i / 10)), i * 2);
  const note = await opus(wav(pcm));
  const before = readdirSync(tmpdir()).filter(n => n.startsWith('kiki-stt-')).length;
  const clips = [];
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const file = request.body.get('file');
    assert.equal(file.type, 'audio/wav');
    clips.push(Buffer.from(await file.arrayBuffer()).length);
    return Response.json({ transcript: 'part' + clips.length });
  });
  assert.equal(await transcribe(note, 'audio/ogg; codecs=opus', 0), 'part1 part2 part3');
  assert.equal(clips.length, 3); // 28 s + 28 s + about 4 s
  assert.ok(clips[0] > 28 * 16000 * 2);
  assert.equal(readdirSync(tmpdir()).filter(n => n.startsWith('kiki-stt-')).length, before);
});

test('delete my data: the worker wipes its own rows for a deleted learner, then confirms', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { forgetIn, forgetOnce } = await import('./enrollment.js');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE handled (peer TEXT, message TEXT, PRIMARY KEY(peer,message)); CREATE TABLE learner_chat (learner TEXT PRIMARY KEY, jid TEXT NOT NULL); CREATE TABLE peer_alias (phone TEXT PRIMARY KEY, learner TEXT NOT NULL)');
  for (const who of ['gone', 'stays']) {
    db.prepare('INSERT INTO handled VALUES (?,?)').run(who, 'm1');
    db.prepare('INSERT INTO learner_chat VALUES (?,?)').run(who, who + '@lid');
    db.prepare('INSERT INTO peer_alias VALUES (?,?)').run(who + '@s.whatsapp.net', who);
  }
  const calls = [];
  const request = async (path, body) => {
    calls.push([path, body]);
    return path === 'forget/claim' ? { job: calls.length > 2 ? null : { id: 7, lease: 'L', learner: 'gone' } } : {};
  };
  assert.equal(await forgetOnce({ request, forget: learner => forgetIn(db, learner) }), true);
  assert.deepEqual(calls[1], ['forget/done', { id: 7, lease: 'L' }]);
  for (const table of ['handled', 'learner_chat', 'peer_alias']) {
    const col = table === 'handled' ? 'peer' : 'learner';
    assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE ${col}='gone'`).get().n, 0);
    assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE ${col}='stays'`).get().n, 1);
  }
  assert.equal(await forgetOnce({ request, forget: () => assert.fail() }), false);
});
