import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHmac } from 'node:crypto';
import ffmpeg from 'ffmpeg-static';

async function transcribeClip(bytes, mime, filename) {
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key || key.startsWith('your_')) throw new Error('Sarvam transcription is not configured');
  const body = new FormData();
  // Sarvam accepts the base media type and rejects WhatsApp's codec parameter.
  const mediaType = mime.split(';', 1)[0].trim().toLowerCase();
  body.append('file', new Blob([bytes], { type: mediaType }), filename);
  body.append('model', 'saaras:v4');
  body.append('mode', 'codemix');
  const response = await fetch('https://api.sarvam.ai/speech-to-text', {
    method: 'POST', body, headers: { 'api-subscription-key': key },
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error('Sarvam transcription HTTP ' + response.status);
  return (await response.json()).transcript?.trim() || '';
}

export async function transcribe(bytes, mime, seconds) {
  if (seconds > 0 && seconds <= 28) return transcribeClip(bytes, mime, 'voice.ogg');
  // Keep long and duration-less WhatsApp notes within the synchronous API limit.
  const dir = await mkdtemp(path.join(tmpdir(), 'kiki-stt-'));
  try {
    const source = path.join(dir, 'input');
    await writeFile(source, bytes);
    await promisify(execFile)(ffmpeg, ['-v','error','-i',source,'-t','121','-vn','-ac','1','-ar','16000',
      '-c:a','pcm_s16le','-f','segment','-segment_time','28',path.join(dir,'clip-%03d.wav')], {timeout:30000});
    const clips = (await readdir(dir)).filter(name=>name.endsWith('.wav')).sort();
    const parts = [];
    for (const name of clips) parts.push(await transcribeClip(await readFile(path.join(dir,name)), 'audio/wav', name));
    return parts.filter(Boolean).join(' ');
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}

export function opus(bytes) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', '48000',
      '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip', '-f', 'ogg', 'pipe:1'],
    { stdio: ['pipe', 'pipe', 'ignore'], timeout: 30000 });
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stdin.on('error', reject);
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error('audio encoding failed')));
    child.stdin.end(bytes);
  });
}

export async function api(path, body) {
  const base = process.env.KIKI_API_URL || 'http://127.0.0.1:3000';
  const res = await fetch(base + '/api/' + path, {
    method: 'POST', body: JSON.stringify(body),
    // The private API checks the worker's token on /api/whatsapp.
    headers: { 'Content-Type': 'application/json', ...(process.env.KIKI_WORKER_TOKEN ? { Authorization: 'Bearer ' + process.env.KIKI_WORKER_TOKEN } : {}) },
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(path + ' HTTP ' + res.status);
  return path === 'tts' ? Buffer.from(await res.arrayBuffer()) : res.json();
}

export function learnerId(secret, peer) {
  return createHmac('sha256', secret).update(peer).digest('hex');
}

const ENTRY = /^(?:hi|hello|hey|नमस्ते|namaste)(?:[\s,]+kiki(?:\s*[·•:,.\-–—]?\s*([a-z]+\s?\d+|[a-z0-9_-]{3,20}))?)?[!.\s]*$/iu;

// Every message runs the mentor journey on the server: the 18+ and AI disclosure, the
// five onboarding questions, then the call link. Replies are { text, clip?, speak? }.
export async function replyToNote({ id, text, typed }, post = api) {
  // "Hi", "Hi Kiki", or "Hi Kiki · NIT2026" (a partner or campaign code from a poster or QR).
  const code = ENTRY.exec(String(text || '').trim())?.[1]?.replace(/\s+/g, '');
  const { replies } = await post('whatsapp/message', { id, text, typed: typed !== false, ...(code ? { code } : {}) });
  return replies || [];
}

export async function fetchClip(clipPath) {
  const base = process.env.KIKI_API_URL || 'http://127.0.0.1:3000';
  const res = await fetch(base + clipPath, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('clip HTTP ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

// The voice note for one reply: Kiki's recorded clip where one matches, else TTS.
// Returns null when the reply is text only; throws when audio is unavailable.
export async function voiceFor(reply, { clip = fetchClip, post = api, encode = opus } = {}) {
  if (reply.clip) return encode(await clip(reply.clip));
  if (reply.speak) return encode(await post('tts', { text: reply.speak }));
  return null;
}

// Send each reply as a voice note followed by its text line. A failed voice note is
// skipped: the text line still carries the question and its options.
export async function sendReplies(send, replies, deps) {
  for (const reply of replies) {
    try {
      const audio = await voiceFor(reply, deps);
      if (audio) await send({ audio, mimetype: 'audio/ogg; codecs=opus', ptt: true });
    } catch (err) {
      console.warn('Voice note skipped:', err.message);
    }
    if (reply.text) await send({ text: reply.text });
  }
}
