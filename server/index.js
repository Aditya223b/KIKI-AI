import { paymentEvents } from './routes/checkout.js';
import mentor from './routes/mentor.js';
import whatsapp from './routes/whatsapp.js';
import './services/whatsappNotify.js';
import './services/callScores.js';
import { processBacklog } from './services/learnerMemory.js';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config, featureStatus } from './config.js';
import { dbPath } from './db.js';
import statusRouter from './routes/status.js';
import userRouter from './routes/user.js';
import turnRouter from './routes/turn.js';
import callRouter from './routes/call.js';
import usageRouter from './routes/usage.js';
import wordsRouter from './routes/words.js';
import mapRouter from './routes/map.js';
import adminRouter from './routes/admin.js';
import ttsRouter from './routes/tts.js';

import { landingServer } from './public.js';
import { protectPrivateApi } from './services/privateApi.js';
import { startCallWatch } from './services/callWatch.js';
import { startRetention } from './services/retention.js';
import { enrollment, workerJobs } from './routes/enrollment.js';

import { startContextIndex } from './services/context.js';
startContextIndex();
// End calls at 0 minutes left, and close calls whose browser went away (charging only the time used).
startCallWatch();
startRetention();
// File any English-coaching call from the last day that ended before its memory job ran.
processBacklog().catch((e) => console.error('[memory] backlog failed', e));
const app = express();
app.disable('x-powered-by');
// Behind Render's (or any) HTTPS proxy: trust its forwarded protocol so session cookies are
// marked secure and req.ip is the visitor's. Only set when the operator configures the hop.
if (process.env.KIKI_TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.KIKI_TRUST_PROXY) ? Number(process.env.KIKI_TRUST_PROXY) : process.env.KIKI_TRUST_PROXY);
app.post('/mentor-api/payment-events',paymentEvents);
app.use(express.json({ limit: '10mb' })); // room for base64 audio later

app.use('/signup',enrollment);
app.use('/mentor-api',mentor);
app.use('/internal/enrollment', workerJobs);
// Every /api route that names a learner needs that learner's session (or the worker's token).
protectPrivateApi(app);
app.use('/api/whatsapp', whatsapp);
// ---- API ----
app.use('/api/status', statusRouter);
app.use('/api/user', userRouter);
app.use('/api/turn', turnRouter);
app.use('/api/call', callRouter);
app.use('/api/usage', usageRouter);
app.use('/api/words', wordsRouter);
app.use('/api/map', mapRouter);
app.use('/api/admin', adminRouter);
app.use('/api/tts', ttsRouter);
app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));

// ---- Frontend (built by Vite into web/dist) ----
const indexHtml = path.join(config.webDist, 'index.html');
if (fs.existsSync(indexHtml)) {
  app.use(express.static(config.webDist, { index: false, maxAge: '1h' }));
  app.get('*', (_req, res) => res.sendFile(indexHtml));
} else {
  app.get('/', (_req, res) =>
    res
      .type('text')
      .send('KIKI API is running. Frontend not built: run `npm run build` in web/, or use `npm run dev` there.'),
  );
}

// ---- Errors: log, never leak internals ----
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'server_error' });
});

if (process.env.KIKI_SIGNUP_PORT) {
  landingServer(app).listen(Number(process.env.KIKI_SIGNUP_PORT),process.env.KIKI_SIGNUP_HOST || '127.0.0.1');
}

app.listen(config.port, process.env.KIKI_BIND_HOST || undefined, () => {
  const s = featureStatus();
  console.log(`KIKI listening on http://localhost:${config.port}`);
  console.log(`  db:  ${dbPath}`);
  console.log(`  llm: ${s.llm === 'not_set' ? 'LLM key not set → demo mode' : `${s.llm} (${s.llmModel})${config.llm.dailyLimit ? `, daily limit ${config.llm.dailyLimit}` : ''}`}`);
  console.log(`  voice: ${s.tts === 'browser' ? 'browser (no TTS key set)' : `${s.tts} TTS (${s.ttsVoice})${s.tts === 'gemini' ? `, ${config.tts.geminiRpm}/min budget` : ''}`}; speech recognition: browser`);
});
