// Reads environment variables and works out which features are switched on.
// Every key is optional: a missing key means "use the free fallback", never a crash.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Local (non-Docker) runs: pick up ../.env if it exists. Docker passes env vars directly.
dotenv.config({ path: path.resolve(__dirname, '../.env') });

// Treat blanks and the untouched placeholders from .env.example as "not set".
function read(name) {
  let v = process.env[name];
  if (v == null) return '';
  // Drop inline comments, including a whole value that is just a comment ("LLM_MODEL=  # …"
  // reaches the app as "# …" through Docker Compose).
  v = String(v).replace(/(^|\s+)#.*$/, '').trim();
  if (!v || /^your_.*_here$/i.test(v)) return '';
  return v;
}

function num(name, fallback) {
  const n = Number(read(name));
  return Number.isFinite(n) && read(name) !== '' ? n : fallback;
}

const LLM_KEYS = {
  openai: read('OPENAI_API_KEY'),
  gemini: read('GEMINI_API_KEY'),
  anthropic: read('ANTHROPIC_API_KEY'),
};

// Fast, low-cost chat models. Checked against each provider's model list (Nov 2026):
// gemini-2.0-flash is shut down; gemini-3.5-flash-lite is Google's fast, stable lite model.
const DEFAULT_MODELS = {
  openai: 'gpt-4o-mini',
  gemini: 'gemini-3.5-flash-lite',
  anthropic: 'claude-haiku-5-5',
};

// A model name that clearly belongs to another provider (e.g. the template's gpt-4o-mini
// left in place with LLM_PROVIDER=gemini) is ignored in favour of the provider's default.
const MODEL_PREFIX = { openai: /^(gpt|o\d|chatgpt)/i, gemini: /^gemini/i, anthropic: /^claude/i };
function modelFor(provider) {
  const m = read('LLM_MODEL');
  if (!provider) return null;
  if (!m) return DEFAULT_MODELS[provider];
  const belongsElsewhere = Object.entries(MODEL_PREFIX).some(([p, re]) => p !== provider && re.test(m));
  if (belongsElsewhere) {
    console.warn(`LLM_MODEL=${m} is not a ${provider} model; using ${DEFAULT_MODELS[provider]} instead.`);
    return DEFAULT_MODELS[provider];
  }
  return m;
}

// Use LLM_PROVIDER if it has a key; otherwise fall back to whichever provider has a key
// (e.g. the template's LLM_PROVIDER=openai left in place with only GEMINI_API_KEY filled in).
const requestedProvider = read('LLM_PROVIDER').toLowerCase();
const firstWithKey = Object.keys(LLM_KEYS).find((p) => LLM_KEYS[p]) || '';
let provider = LLM_KEYS[requestedProvider] !== undefined ? requestedProvider : firstWithKey;
if (provider && !LLM_KEYS[provider] && firstWithKey) {
  console.warn(`LLM_PROVIDER=${provider} has no key; using ${firstWithKey}, which does.`);
  provider = firstWithKey;
}
const llmEnabled = Boolean(provider && LLM_KEYS[provider]);

const sarvamKey = read('SARVAM_API_KEY');

// Kiki's natural voice (text-to-speech): Sarvam when SARVAM_API_KEY is set, else the browser's
// built-in voice. Gemini TTS is opt-in (TTS_PROVIDER=gemini): its free tier allows only 10 requests
// a day and 3 a minute, so it's only worth it with billing turned on.
const ttsRequested = read('TTS_PROVIDER').toLowerCase();
const ttsProvider =
  ttsRequested === 'elevenlabs' ? (read('ELEVENLABS_API_KEY') ? 'elevenlabs' : null) :
  ttsRequested === 'browser'
    ? null
    : ttsRequested === 'sarvam'
      ? (sarvamKey ? 'sarvam' : null)
      : ttsRequested === 'gemini'
        ? (LLM_KEYS.gemini ? 'gemini' : null)
        : sarvamKey
          ? 'sarvam'
          : null;

export const config = {
  port: num('PORT', 3000),
  dataDir: read('DATA_DIR') || path.resolve(__dirname, '../data'),
  // Protects /admin and /api/admin. Unset = open (fine on your own machine, not on a public link).
  adminPassword: read('ADMIN_PASSWORD') || null,
  webDist: path.resolve(__dirname, '../web/dist'),

  llm: {
    enabled: llmEnabled,
    provider: llmEnabled ? provider : null,
    requestedProvider: requestedProvider || null,
    model: modelFor(provider),
    apiKey: llmEnabled ? LLM_KEYS[provider] : null,
    temperature: num('LLM_TEMPERATURE', 0.4),
    // Your provider's requests-per-day limit (see AI Studio → Rate limits for Gemini).
    // Only used to show "requests left today"; blank = unknown.
    dailyLimit: num('LLM_DAILY_LIMIT', null),
  },

  sarvam: {
    enabled: Boolean(sarvamKey),
    apiKey: sarvamKey || null,
    ttsSpeaker: read('SARVAM_TTS_SPEAKER') || 'simran_enhi_companion',
  },

  tts: {
    provider: ttsProvider, // 'sarvam' | 'gemini' | null (browser voice)
    elevenKey: read('ELEVENLABS_API_KEY'),
    elevenVoice: read('ELEVENLABS_VOICE_ID') || 'JBFqnCBsd6RMkjVDRZzb',
    geminiKey: LLM_KEYS.gemini || null,
    geminiModel: read('GEMINI_TTS_MODEL') || 'gemini-3.8-flash-lite-tts',
    geminiVoice: read('GEMINI_TTS_VOICE') || 'Sulafat',
    // Gemini's free tier allows 3 TTS requests per minute (and 10 a day); raise this with billing on.
    geminiRpm: num('GEMINI_TTS_RPM', 3),
  },

  behaviour: {
    silenceEndMs: num('SILENCE_END_MS', 1500),
    sttMinConfidence: num('STT_MIN_CONFIDENCE', 0.6),
    maxCallSeconds: num('MAX_CALL_SECONDS', 600),
  },
};

// Public, key-free summary used by GET /api/status.
export function featureStatus() {
  return {
    llm: config.llm.enabled ? config.llm.provider : 'not_set',
    llmModel: config.llm.enabled ? config.llm.model : null,
    // Speech recognition is the browser's. Kiki's voice: Sarvam / Gemini TTS when a key allows it.
    stt: 'browser',
    tts: config.tts.provider || 'browser',
    ttsVoice: config.tts.provider === 'elevenlabs' ? config.tts.elevenVoice : config.tts.provider === 'sarvam' ? config.sarvam.ttsSpeaker : config.tts.provider === 'gemini' ? config.tts.geminiVoice : null,
    sarvamKeySet: config.sarvam.enabled,
    demoMode: !config.llm.enabled,
    behaviour: { ...config.behaviour },
  };
}
