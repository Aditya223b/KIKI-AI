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
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(path + ' HTTP ' + res.status);
  return path === 'tts' ? Buffer.from(await res.arrayBuffer()) : res.json();
}

export function learnerId(secret, peer) {
  return createHmac('sha256', secret).update(peer).digest('hex');
}

const ENTRY = /^(?:hi|hello|hey|नमस्ते|namaste)(?:[\s,]+kiki(?:\s*[·•:,.\-–—]?\s*([a-z]+\s?\d+|[a-z0-9_-]{3,20}))?)?[!.\s]*$/iu;

export async function replyToNote({ id, text, typed, durationMs }, post = api) {
  const profile = await post('user', { id });
  // "Hi", "Hi Kiki", or "Hi Kiki · NIT2026" (a partner or campaign code from a poster or QR).
  const entry = ENTRY.exec(String(text || '').trim());
  if (entry?.[1]) await post('user/source', { id, code: entry[1].replace(/\s+/g, '') }).catch(() => {});
  if (profile.messages.every(m => m.role === 'kiki') && entry) {
    return profile.messages.map(m => m.text);
  }
  const result = await post('turn', { userId: id, mode: 'chat', text, typed, durationMs, channel: 'whatsapp' });
  return result.messages.filter(m => m.role === 'kiki').map(m => m.text);
}
