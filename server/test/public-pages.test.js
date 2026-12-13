import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiki-pages-'));
Object.assign(process.env, { DATA_DIR: dir, ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '', SARVAM_API_KEY: '' });
const { landingServer } = await import('../public.js');

// Every page a learner can be sent to: WhatsApp links open /me and /call, and /policies is linked from /me.
const PAGES = ['/', '/call', '/me', '/policies', '/partner/NIT2026', '/u/abc', '/u/abc/pay'];

test('the public site and Vercel serve every learner page, including /me and /policies', async (t) => {
  // The pages are the built index.html; a stand-in keeps this test independent of web/dist.
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) =>
    String(file).endsWith('index.html') ? '<html><head></head><body></body></html>' : read(file, ...rest));
  const app = express();
  const server = await new Promise((resolve) => {
    const s = landingServer(app).listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const page of PAGES) {
    const res = await fetch(base + page + (page === '/me' ? '?wa=token' : ''));
    assert.equal(res.status, 200, page);
    assert.match(await res.text(), /<meta name="kiki-site" content="learners">/, page);
  }

  const vercel = JSON.parse(read(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const rewritten = new Set(vercel.rewrites.filter((r) => r.destination === '/index.html').map((r) => r.source));
  for (const page of ['/call', '/me', '/policies', '/practice']) assert.ok(rewritten.has(page), 'vercel.json rewrites ' + page);
});
