// Kiki's natural voice: text → WAV with Sarvam Bulbul or Gemini TTS (see config.tts).
// Every line is cached on disk (DATA_DIR/tts-cache), so repeated lines cost nothing.
// Gemini's free tier allows only a few TTS requests per minute: a small budget keeps us under it,
// and when it's spent the caller falls back to the browser's voice for that line.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { post, LlmError } from './llm.js';
import { recordRequest, recordTts, nextPacificMidnight } from './usage.js';

const STYLE = 'Say warmly and playfully, like a cheerful young Indian friend';
const cacheDir = path.join(config.dataDir, 'tts-cache');
fs.mkdirSync(cacheDir, { recursive: true });

let pausedUntil = 0; // after a daily quota error: browser voice until the reset
const recent = []; // timestamps of Gemini TTS requests in the last minute

export function ttsInfo() {
  const provider = config.tts.provider;
  return {
    provider,
    model: provider === 'elevenlabs' ? 'eleven_multilingual_v2' : provider === 'sarvam' ? 'bulbul:v4-flash' : provider === 'gemini' ? config.tts.geminiModel : null,
    voice: provider === 'elevenlabs' ? config.tts.elevenVoice : provider === 'sarvam' ? config.sarvam.ttsSpeaker : provider === 'gemini' ? config.tts.geminiVoice : null,
    paused: Date.now() < pausedUntil,
  };
}

export const ttsEnabled = () => Boolean(config.tts.provider) && Date.now() >= pausedUntil;

// Kiki's lines are romanised (Latin script); Devanagari/Tamil/Kannada lines get their own code.
function languageCode(text) {
  if (/[ऀ-ॿ]/.test(text)) return 'hi-IN';
  if (/[஀-௿]/.test(text)) return 'ta-IN';
  if (/[ಀ-೿]/.test(text)) return 'kn-IN';
  return 'en-IN';
}

const clean = (text) =>
  String(text || '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);

function cachePath(text) {
  const { provider, model, voice } = ttsInfo();
  const key = crypto.createHash('sha1').update([provider, model, voice, STYLE, text].join('|')).digest('hex');
  return path.join(cacheDir, `${key}.wav`);
}

export function cached(text) {
  const file = cachePath(clean(text));
  return fs.existsSync(file) ? file : null;
}

// Make a little room in the cache now and then (keep the newest ~400 lines).
function prune() {
  try {
    const files = fs.readdirSync(cacheDir).map((f) => ({ f, t: fs.statSync(path.join(cacheDir, f)).mtimeMs }));
    if (files.length <= 450) return;
    files.sort((a, b) => a.t - b.t).slice(0, files.length - 400).forEach(({ f }) => fs.unlinkSync(path.join(cacheDir, f)));
  } catch {
    /* ignore */
  }
}

async function geminiTts(text) {
  const now = Date.now();
  while (recent.length && now - recent[0] > 60000) recent.shift();
  if (recent.length >= config.tts.geminiRpm) {
    throw new LlmError('TTS per-minute budget used', { status: 429, rateLimited: true, retryAfterMs: 60000 - (now - recent[0]) });
  }
  recent.push(now);
  const model = config.tts.geminiModel;
  try {
    const data = await post(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { 'x-goog-api-key': config.tts.geminiKey },
      {
        contents: [{ parts: [{ text: `${STYLE}: ${text}` }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.tts.geminiVoice } } },
        },
      },
    );
    const part = data?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    if (!part) throw new LlmError('no audio in TTS response');
    let audio = Buffer.from(part.inlineData.data, 'base64');
    if (!audio.subarray(0, 4).equals(Buffer.from('RIFF'))) audio = wavFromPcm(audio, 24000); // raw PCM → WAV
    const u = data.usageMetadata || {};
    recordRequest({ provider: 'gemini', model, ok: true, inputTokens: u.promptTokenCount || 0, outputTokens: u.candidatesTokenCount || 0 });
    return audio;
  } catch (e) {
    recordRequest({ provider: 'gemini', model, ok: false, rateLimited: e.rateLimited });
    throw e;
  }
}

async function sarvamTts(text) {
  const model = 'bulbul:v4-flash';
  try {
    const data = await post(
      'https://api.sarvam.ai/text-to-speech',
      { 'api-subscription-key': config.sarvam.apiKey },
      { text, language_code: languageCode(text), speaker: config.sarvam.ttsSpeaker, model, speech_sample_rate: 24000 },
    );
    const b64 = (data?.audios || []).join('');
    if (!b64) throw new LlmError('no audio in Sarvam response');
    recordRequest({ provider: 'sarvam', model, ok: true, inputTokens: text.length, outputTokens: 0 });
    return Buffer.from(b64, 'base64');
  } catch (e) {
    recordRequest({ provider: 'sarvam', model, ok: false, rateLimited: e.rateLimited });
    throw e;
  }
}

async function elevenTts(text) {
  const voice = encodeURIComponent(config.tts.elevenVoice);
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=pcm_24000`, {
    method: 'POST',
    headers: { 'xi-api-key': config.tts.elevenKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new LlmError('ElevenLabs HTTP ' + res.status, { status: res.status });
  return wavFromPcm(Buffer.from(await res.arrayBuffer()), 24000);
}

function wavFromPcm(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const inFlight = new Map(); // text → Promise, so the same line isn't generated twice at once

/** Text → path of a WAV file (from the cache, or freshly generated). Throws LlmError if unavailable. */
export async function synthesize(rawText) {
  if (!ttsEnabled()) throw new LlmError('tts_off');
  const text = clean(rawText);
  if (!text) throw new LlmError('empty');
  const file = cachePath(text);
  const provider = config.tts.provider;
  const { model } = ttsInfo();
  if (fs.existsSync(file)) {
    recordTts({ provider, model, cacheHit: true });
    return file;
  }
  if (inFlight.has(file)) return inFlight.get(file);
  const job = (async () => {
    const t0 = Date.now();
    try {
      const generate = { elevenlabs: elevenTts, sarvam: sarvamTts, gemini: geminiTts }[provider];
      const audio = await generate(text);
      fs.writeFileSync(file, audio);
      recordTts({ provider, model, chars: text.length });
      console.log(`[tts] ${config.tts.provider} · ${Date.now() - t0} ms · ${text.length} chars`);
      prune();
      return file;
    } catch (e) {
      recordTts({ provider, model, ok: false });
      // A daily quota error: use the browser voice until the reset (midnight Pacific).
      if (e.rateLimited && !e.perMinute && !/budget/.test(e.message)) {
        pausedUntil = Date.parse(nextPacificMidnight());
        console.warn('[tts] daily quota reached: browser voice until the reset');
      }
      throw e;
    } finally {
      inFlight.delete(file);
    }
  })();
  inFlight.set(file, job);
  return job;
}
