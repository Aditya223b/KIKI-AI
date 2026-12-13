// Admin dashboard API (/api/admin/*): the whole system at a glance, for the team, not for learners.
// Protected by ADMIN_PASSWORD (sent as the x-admin-key header); closed when it isn't set.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { config, featureStatus } from '../config.js';
import { db, dbPath, users, memory } from '../db.js';
import { publicUser } from '../services/userView.js';
import { pacificDay } from '../services/usage.js';
import { ttsInfo } from '../services/tts.js';
import { listPayments, refundPayment } from '../services/payments.js';

const router = Router();
const startedAt = new Date().toISOString();

// Sarvam's published price for Bulbul v4 Flash: ₹20 per 10,000 characters, with ₹100 free credit on sign-up.
const SARVAM_INR_PER_1K_CHARS = 2;
const SARVAM_FREE_CREDIT_INR = 100;

function sameSecret(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Closed when ADMIN_PASSWORD is not set: the admin tools show every learner.
router.use((req, res, next) => {
  if (!config.adminPassword) return res.status(401).json({ error: 'admin_password_not_set' });
  if (sameSecret(req.get('x-admin-key'), config.adminPassword)) return next();
  res.status(401).json({ error: 'admin_auth' });
});

const parse = (meta) => {
  try {
    return JSON.parse(meta || '{}');
  } catch {
    return {};
  }
};

function lastDays(n) {
  const days = [];
  for (let i = n - 1; i >= 0; i--) days.push(pacificDay(new Date(Date.now() - i * 86400000)));
  return days;
}

function dirStats(dir) {
  try {
    const files = fs.readdirSync(dir);
    return { files: files.length, bytes: files.reduce((sum, f) => sum + (fs.statSync(path.join(dir, f)).size || 0), 0) };
  } catch {
    return { files: 0, bytes: 0 };
  }
}

function credits() {
  const today = pacificDay();
  const days = lastDays(7);
  const llmRows = db.prepare('SELECT * FROM llm_usage').all();
  const sum = (rows, f) => rows.reduce((n, r) => n + (r[f] || 0), 0);
  const llmToday = llmRows.filter((r) => r.day === today);
  const ttsRows = db.prepare('SELECT * FROM tts_usage').all();
  const ttsToday = ttsRows.filter((r) => r.day === today);
  const sarvamChars = sum(ttsRows.filter((r) => r.provider === 'sarvam'), 'chars');
  const spent = (sarvamChars / 1000) * SARVAM_INR_PER_1K_CHARS;
  return {
    llm: {
      provider: config.llm.enabled ? config.llm.provider : null,
      model: config.llm.enabled ? config.llm.model : null,
      dailyLimit: config.llm.dailyLimit,
      today: {
        requests: sum(llmToday, 'requests'),
        failures: sum(llmToday, 'failures'),
        rateLimited: sum(llmToday, 'rate_limited'),
        inputTokens: sum(llmToday, 'input_tokens'),
        outputTokens: sum(llmToday, 'output_tokens'),
      },
      total: { requests: sum(llmRows, 'requests'), inputTokens: sum(llmRows, 'input_tokens'), outputTokens: sum(llmRows, 'output_tokens') },
      days: days.map((d) => ({ day: d, requests: sum(llmRows.filter((r) => r.day === d), 'requests') })),
    },
    tts: {
      ...ttsInfo(),
      today: {
        requests: sum(ttsToday, 'requests'),
        chars: sum(ttsToday, 'chars'),
        failures: sum(ttsToday, 'failures'),
        cacheHits: sum(ttsToday, 'cache_hits'),
      },
      total: { requests: sum(ttsRows, 'requests'), chars: sum(ttsRows, 'chars'), cacheHits: sum(ttsRows, 'cache_hits') },
      days: days.map((d) => ({ day: d, chars: sum(ttsRows.filter((r) => r.day === d), 'chars') })),
      sarvam: {
        chars: sarvamChars,
        spentInr: Math.round(spent * 100) / 100,
        freeCreditInr: SARVAM_FREE_CREDIT_INR,
        inrPer1kChars: SARVAM_INR_PER_1K_CHARS,
      },
    },
  };
}

router.get('/overview', (_req, res) => {
  const counts = Object.fromEntries(
    ['users', 'messages', 'calls', 'memory_facts', 'words'].map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]),
  );
  const userRows = db
    .prepare(
      `SELECT u.*,
        (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.role = 'user') AS user_messages,
        (SELECT COUNT(*) FROM calls c WHERE c.user_id = u.id AND EXISTS (SELECT 1 FROM messages m WHERE m.call_id = c.id AND m.role = 'user')) AS calls,
        (SELECT COUNT(*) FROM memory_facts f WHERE f.user_id = u.id) AS facts,
        (SELECT COUNT(*) FROM words w WHERE w.user_id = u.id) AS words,
        (SELECT MAX(created_at) FROM messages m WHERE m.user_id = u.id) AS last_active
       FROM users u ORDER BY last_active DESC NULLS LAST LIMIT 200`,
    )
    .all();
  const recentCalls = db
    .prepare(
      `SELECT c.*, u.name, u.mother_tongue, u.target_lang,
        (SELECT COUNT(*) FROM messages m WHERE m.call_id = c.id AND m.role = 'user') AS lines
       FROM calls c JOIN users u ON u.id = c.user_id ORDER BY c.id DESC LIMIT 20`,
    )
    .all()
    .filter((c) => c.lines > 0)
    .map((c) => ({
      id: c.id,
      user: c.name || 'Unnamed',
      userId: c.user_id,
      pair: c.mother_tongue && c.target_lang ? `${c.mother_tongue} → ${c.target_lang}` : null,
      startedAt: c.started_at,
      minutes: c.ended_at ? Math.max(1, Math.round((new Date(c.ended_at) - new Date(c.started_at)) / 60000)) : null,
      lines: c.lines,
      targetWords: c.target_words_count,
      noiseFailures: c.noise_failures,
    }));
  const safety = db
    .prepare(
      `SELECT m.*, u.name FROM messages m JOIN users u ON u.id = m.user_id
       WHERE m.role = 'kiki' AND (m.meta LIKE '%"special":"crisis"%' OR m.meta LIKE '%"special":"blocked"%')
       ORDER BY m.id DESC LIMIT 20`,
    )
    .all()
    .map((m) => {
      const meta = parse(m.meta);
      const said = db.prepare("SELECT text FROM messages WHERE user_id = ? AND role = 'user' AND id < ? ORDER BY id DESC LIMIT 1").get(m.user_id, m.id);
      return { id: m.id, user: m.name || 'Unnamed', userId: m.user_id, at: m.created_at, type: meta.special, topic: meta.topic || null, by: meta.by || 'keywords', said: said?.text || '' };
    });
  const activity = db
    .prepare(
      `SELECT m.id, m.user_id, m.role, m.text, m.kind, m.meta, m.created_at, u.name FROM messages m JOIN users u ON u.id = m.user_id
       ORDER BY m.id DESC LIMIT 30`,
    )
    .all()
    .map((m) => ({ id: m.id, user: m.name || 'Unnamed', userId: m.user_id, role: m.role, kind: m.kind, text: m.text, at: m.created_at, typed: Boolean(parse(m.meta).typed) }));

  res.json({
    adminProtected: Boolean(config.adminPassword),
    system: {
      startedAt,
      uptimeSec: Math.round(process.uptime()),
      node: process.version,
      db: { path: dbPath, bytes: fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0 },
      ttsCache: dirStats(path.join(config.dataDir, 'tts-cache')),
      status: featureStatus(),
      keys: {
        gemini: Boolean(process.env.GEMINI_API_KEY && !/^your_/.test(process.env.GEMINI_API_KEY)),
        openai: Boolean(process.env.OPENAI_API_KEY && !/^your_/.test(process.env.OPENAI_API_KEY)),
        anthropic: Boolean(process.env.ANTHROPIC_API_KEY && !/^your_/.test(process.env.ANTHROPIC_API_KEY)),
        sarvam: config.sarvam.enabled,
      },
    },
    counts,
    credits: credits(),
    users: userRows.map((u) => {
      const pu = publicUser(u);
      return {
        id: u.id,
        name: u.name || null,
        pair: pu.pair ? `${u.mother_tongue} → ${u.target_lang}` : null,
        goal: u.goal || null,
        step: pu.step,
        dial: u.dial,
        callTime: u.call_time || null,
        createdAt: u.created_at,
        lastActive: u.last_active,
        messages: u.user_messages,
        calls: u.calls,
        facts: u.facts,
        words: u.words,
      };
    }),
    recentCalls,
    safety,
    activity,
  });
});

router.get('/user/:id', (req, res) => {
  const user = users.get(req.params.id);
  if (!user) return res.status(404).json({ error: 'user_not_found' });
  const rows = db.prepare('SELECT * FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT 120').all(user.id).reverse();
  res.json({
    user: { ...publicUser(user), createdAt: user.created_at },
    facts: memory.all(user.id).map((f) => ({ id: f.id, fact: f.fact, category: f.category, about: f.about, at: f.created_at, callId: f.call_id })),
    words: db.prepare('SELECT word, status, correct_uses FROM words WHERE user_id = ? ORDER BY correct_uses DESC').all(user.id),
    messages: rows.map((m) => {
      const meta = parse(m.meta);
      return { id: m.id, role: m.role, kind: m.kind, callId: m.call_id, text: m.text, at: m.created_at, special: meta.special || null, recasts: meta.recasts || [], typed: Boolean(meta.typed) };
    }),
  });
});

// Payments and the Refund action. The refund rule (days since paying, share of minutes used)
// comes from policies.json; services/payments.js checks it again before anything moves.
router.get('/payments', (req, res) => res.json({ payments: listPayments() }));
router.post('/payments/:id/refund', async (req, res) => {
  try {
    res.json(await refundPayment(req.params.id));
  } catch (e) {
    if (!e.status) console.error('[admin] refund failed');
    res.status(e.status || 500).json({ error: e.status ? e.message : 'refund_failed' });
  }
});

export default router;
