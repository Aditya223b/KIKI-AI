import { spawn } from 'node:child_process';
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

const RATE = 16000, CLIP_SECONDS = 28;

// A WAV file around raw 16-bit mono PCM, built in memory.
export function wav(pcm) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

// Decodes a voice note to 16 kHz mono PCM through ffmpeg's stdin and stdout: no file on disk.
function decode(bytes) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-t', '121', '-vn', '-ac', '1', '-ar', String(RATE),
      '-f', 's16le', '-c:a', 'pcm_s16le', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'], timeout: 30000 });
    const chunks = [];
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stdin.on('error', reject);
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error('audio decoding failed')));
    child.stdin.end(bytes);
  });
}

// Audio stays in memory from download to transcript; nothing is written to disk.
export async function transcribe(bytes, mime, seconds) {
  if (seconds > 0 && seconds <= CLIP_SECONDS) return transcribeClip(bytes, mime, 'voice.ogg');
  // Long and duration-less notes are cut into clips within the synchronous API limit.
  const pcm = await decode(bytes);
  const step = CLIP_SECONDS * RATE * 2, parts = [];
  for (let at = 0, n = 0; at < pcm.length; at += step, n++)
    parts.push(await transcribeClip(wav(pcm.subarray(at, at + step)), 'audio/wav', `clip-${String(n).padStart(3, '0')}.wav`));
  return parts.filter(Boolean).join(' ');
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
