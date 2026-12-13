import { deliverSignups } from './enrollment.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import makeSocket, { DisconnectReason, downloadMediaMessage, jidNormalizedUser, normalizeMessageContent,
  useMultiFileAuthState } from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';
import { api, learnerId, opus, replyToNote, transcribe } from './bridge.js';

process.umask(0o077);
const dir = path.resolve(process.env.WA_STATE_DIR || '../data/whatsapp');
fs.mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(path.join(dir, 'worker.db'));
db.exec('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT); CREATE TABLE IF NOT EXISTS handled (peer TEXT, message TEXT, PRIMARY KEY(peer,message))');
db.prepare("INSERT OR IGNORE INTO settings VALUES ('secret', ?)").run(randomBytes(32).toString('hex'));
const secret = db.prepare("SELECT value FROM settings WHERE name='secret'").get().value;
const claim = db.prepare('INSERT OR IGNORE INTO handled VALUES (?,?)');
const logger = pino({ level: 'silent' });
const queues = new Map();
const maxBytes = 8 * 1024 * 1024;
let retry = 1000;

async function handle(sock, msg, jid, id, content) {
  // Claim before making external calls. Replayed deliveries cannot advance onboarding twice.
  if (!claim.run(id, msg.key.id).changes) return;
  const send = payload => sock.sendMessage(jid, payload);
  const audio = content.audioMessage;
  let text = content.conversation || content.extendedTextMessage?.text || '';
  if (audio) {
    try {
      if (Number(audio.seconds) > 120 || Number(audio.fileLength) > maxBytes) throw new Error('voice note too long');
      const stream = await downloadMediaMessage(msg, 'stream', {}, { logger, reuploadRequest: sock.updateMediaMessage });
      const chunks = [];
      let length = 0;
      for await (const chunk of stream) {
        length += chunk.length;
        if (length > maxBytes) throw new Error('voice note too long');
        chunks.push(chunk);
      }
      text = await transcribe(Buffer.concat(chunks), audio.mimetype || 'audio/ogg', Number(audio.seconds));
      if (!text) throw new Error('empty transcript');
    } catch (err) {
      console.warn('Voice input:', err.message);
      await send({ text: 'I couldn’t transcribe that. Try a shorter voice note (under two minutes), or type your answer.' });
      return;
    }
  }
  let lines;
  try {
    let line;
    if (process.env.KIKI_WORKER_TOKEN) {
      const response=await fetch((process.env.KIKI_API_URL || 'http://127.0.0.1:3000')+'/internal/enrollment/reply',{
        method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.KIKI_WORKER_TOKEN},
        body:JSON.stringify({id,text,voice:!!audio}),signal:AbortSignal.timeout(10000)
      });
      if(!response.ok) throw Error('Enrollment reply HTTP '+response.status);
      ({line}=await response.json());
    }
    lines = line ? [line] : await replyToNote({ id, text, typed: !audio, durationMs: Number(audio?.seconds || 0) * 1000 });
  } catch (err) {
    console.warn('Kiki API:', err.message);
    await send({ text: 'I couldn’t finish that reply. Please try again in a moment.' });
    return;
  }
  for (const line of lines) {
    if (/https?:\/\//.test(line)) { await send({text:line}); continue; }
    let payload = { text: line };
    try {
      payload = { audio: await opus(await api('tts', { text: line })), mimetype: 'audio/ogg; codecs=opus', ptt: true };
    } catch (err) {
      console.warn('Voice output fell back to text:', err.message);
    }
    await send(payload);
  }
}

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(dir, 'auth'));
  const sock = makeSocket({ auth: state, logger, syncFullHistory: false, markOnlineOnConnect: false });
  db.exec('CREATE TABLE IF NOT EXISTS peer_alias (phone TEXT PRIMARY KEY, learner TEXT NOT NULL)');
  async function resolveLearner(jid, alt) {
    const ids = [jid, alt].filter(Boolean).map(jidNormalizedUser);
    let phone = ids.find(v => v.endsWith('@s.whatsapp.net'));
    let lid = ids.find(v => v.endsWith('@lid'));
    const mapping = sock.signalRepository.lidMapping;
    if (!phone && lid) phone = await mapping.getPNForLID(lid);
    if (!lid && phone) lid = await mapping.getLIDForPN(phone);
    const candidate = learnerId(secret, lid || phone || ids[0]);
    if (!phone) return candidate;
    db.prepare('INSERT OR IGNORE INTO peer_alias VALUES (?,?)').run(phone,candidate);
    return db.prepare('SELECT learner FROM peer_alias WHERE phone=?').get(phone).learner;
  }
  let stopDelivery = () => {};
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', ({ qr, connection, lastDisconnect }) => {
    if (qr) {
      console.log('On Kiki’s phone open WhatsApp → Linked devices → Link a device. Scan privately.');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'open') { retry = 1000; stopDelivery(); stopDelivery = deliverSignups(sock,resolveLearner); console.log('Kiki is connected. Send a direct message from a second number.'); }
    if (connection === 'close') {
      stopDelivery();
      const status = lastDisconnect?.error?.output?.statusCode;
      if (status === DisconnectReason.loggedOut || status === DisconnectReason.connectionReplaced) {
        console.error('Session ended. Stop any other worker. For a logout, move the auth folder aside and restart to pair again.');
        process.exit(1);
      }
      console.warn('WhatsApp disconnected:', status, 'retrying in', retry, 'ms');
      setTimeout(() => connect().catch(fatal), retry);
      retry = Math.min(30000, retry * 2);
    }
  });
  sock.ev.on('messages.upsert', ({ type, messages }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      const { remoteJid: jid, remoteJidAlt, id: messageId, fromMe } = msg.key;
      if (fromMe || !messageId || !jid || !/@(s\.whatsapp\.net|lid)$/.test(jid)) continue;
      const content = normalizeMessageContent(msg.message);
      if (!content?.audioMessage && !content?.conversation && !content?.extendedTextMessage?.text) continue;
      const queueKey = jidNormalizedUser(jid);
      const job = (queues.get(queueKey) || Promise.resolve()).then(async () => handle(sock, msg, jid, await resolveLearner(jid, remoteJidAlt), content))
        .catch(() => console.error('WhatsApp delivery failed. Ask the tester to send a new message.'));
      queues.set(queueKey, job);
      job.finally(() => { if (queues.get(queueKey) === job) queues.delete(queueKey); });
    }
  });
}

function fatal(error) { console.error('Worker startup failed:', error.message); process.exit(1); }
connect().catch(fatal);
