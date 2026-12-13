import test from 'node:test';
import assert from 'node:assert/strict';
import { learnerId, replyToNote } from './bridge.js';

test('learner IDs are stable across restarts and separate across chats', () => {
  const a = learnerId('installation secret', '123@lid');
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.equal(a, learnerId('installation secret', '123@lid'));
  assert.notEqual(a, learnerId('installation secret', '456@lid'));
});

test('Hi in a new chat plays the onboarding introduction', async () => {
  const post = async path => {
    assert.equal(path, 'user');
    return { messages: [{ role: 'kiki', text: "What's your name?" }] };
  };
  assert.deepEqual(await replyToNote({ id: 'learner-1', text: 'Hi!' }, post), ["What's your name?"]);
});

test('a first voice memo is processed and only Kiki replies are delivered', async () => {
  const post = async (path, body) => {
    if (path === 'user') return { messages: [{ role: 'kiki', text: 'Hello!' }] };
    assert.deepEqual(body, { userId: 'learner-1', mode: 'chat', channel: 'whatsapp',
      typed: false, text: 'My name is Priya', durationMs: 2000 });
    return { messages: [{ role: 'user', text: body.text }, { role: 'kiki', text: 'Hi Priya!' }] };
  };
  assert.deepEqual(await replyToNote({ id: 'learner-1', typed: false, text: 'My name is Priya', durationMs: 2000 }, post), ['Hi Priya!']);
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

test('"Hi Kiki · CODE" records the entry code and plays the introduction', async () => {
  for (const [text, code] of [['Hi Kiki · NIT2026', 'NIT2026'], ['hi kiki NIT2026!', 'NIT2026'], ['Hi Kiki, NIT 2026', 'NIT2026'], ['Hello Kiki: speak26', 'speak26']]) {
    const calls = [];
    const post = async (path, body) => {
      calls.push([path, body]);
      return path === 'user' ? { messages: [{ role: 'kiki', text: "What's your name?" }] } : {};
    };
    assert.deepEqual(await replyToNote({ id: 'learner-1', text }, post), ["What's your name?"]);
    assert.deepEqual(calls[1], ['user/source', { id: 'learner-1', code }]);
  }
});

test('plain "Hi Kiki" and "Hi Priya" record no entry code', async () => {
  const seen = [];
  const post = async (path, body) => { seen.push(path); return path === 'user' ? { messages: [{ role: 'kiki', text: 'Hello!' }] } : { messages: [] }; };
  await replyToNote({ id: 'learner-1', text: 'Hi Kiki' }, post);
  await replyToNote({ id: 'learner-1', text: 'Hi Priya' }, post);
  assert.ok(!seen.includes('user/source'));
});
