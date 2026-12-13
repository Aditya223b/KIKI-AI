// One user turn on a call: listen until the person has finished speaking.
// The browser's speech recognition supplies the words; the turn ends when either
//  • the mic VAD hears speech followed by SILENCE_END_MS of silence, or
//  • recognition has words and no new results for SILENCE_END_MS (+ a little).
// Phones (Android) can't share the mic between recognition and recording, so there
// we rely on recognition alone (mic = null).
import { browserSttSupported } from './browserStt.js';
import { createVad, startRecording } from './recorder.js';

const SR = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
const MAX_TURN_MS = 30000;

// Words that usually mean the sentence isn't finished yet ("Today I went to the…", "aur phir…").
const CONTINUERS = new Set([
  'and', 'but', 'so', 'or', 'because', 'cause', 'the', 'a', 'an', 'to', 'of', 'in', 'on', 'at', 'with', 'for', 'from',
  'my', 'your', 'i', "i'm", 'is', 'was', 'are', 'were', 'am', 'have', 'had', 'will', 'then', 'that', 'which', 'when', 'like',
  'um', 'umm', 'uh', 'uhh', 'hmm', 'er', 'erm', 'aur', 'ki', 'ke', 'ka', 'ko', 'mein', 'me', 'se', 'toh', 'to', 'par', 'pe',
  'lekin', 'kyunki', 'jo', 'phir', 'matlab', 'woh', 'yeh', 'mera', 'meri', 'main',
  'और', 'की', 'के', 'का', 'को', 'में', 'से', 'तो', 'पर', 'लेकिन', 'क्योंकि', 'जो', 'फिर', 'मतलब', 'मेरा', 'मेरी', 'मैं',
]);

// How much silence ends the turn, given what has been said so far. Learners pause to find
// words, so short or unfinished-sounding sentences get extra time.
const QUICK_END_MS = 450;

export function silenceNeeded(text, base) {
  const words = text.toLowerCase().replace(/[.,!?।]+$/u, '').split(/\s+/).filter(Boolean);
  let ms = base;
  if (words.length < 3) ms += 800;
  if (words.length && CONTINUERS.has(words[words.length - 1])) ms += 1200;
  return ms;
}

// useStt=false (Phase 4, Sarvam): no browser recognition; the VAD alone ends the turn.
export function listenForTurn({ lang, mic, silenceEndMs = 1200, record = false, useStt = true, onLevel, onInterim }) {
  let finished = false;
  let aborted = false;
  let abortReason = null;
  let noise = false;
  let finalText = '';
  let interimText = '';
  let confidences = [];
  let lastResultAt = 0;
  let sttError = null;
  let rec = null;
  let recEnded = null;
  const t0 = performance.now();

  let resolveDone;
  const done = new Promise((r) => (resolveDone = r));

  const vad = mic ? createVad(mic, { silenceEndMs, onLevel }) : null;
  const recording = record && mic ? startRecording(mic) : null;

  const currentText = () => (finalText + ' ' + interimText).replace(/\s+/g, ' ').trim();

  function startRecognition() {
    if (!useStt || !SR || !browserSttSupported) return;
    rec = new SR();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let sessionFinal = '';
    const before = currentText();
    rec.onresult = (e) => {
      sessionFinal = '';
      interimText = '';
      const conf = [];
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          sessionFinal += r[0].transcript + ' ';
          if (r[0].confidence > 0) conf.push(r[0].confidence);
        } else interimText += r[0].transcript + ' ';
      }
      finalText = (before + ' ' + sessionFinal).trim();
      confidences = conf;
      lastResultAt = performance.now();
      onInterim?.(currentText());
      if (!vad) onLevel?.(0.6);
    };
    rec.onerror = (e) => {
      if (e.error !== 'no-speech' && e.error !== 'aborted') {
        sttError = e.error;
        if (!finished) void finish();
      }
    };
    recEnded = new Promise((r) => {
      rec.onend = () => {
        r();
        // Chrome stops recognition by itself after a while of silence: keep listening.
        if (!finished && !sttError) {
          try {
            startRecognition();
          } catch {
            sttError='start-failed';
            void finish();
          }
        } else if (!finished && sttError) {
          finish();
        }
      };
    });
    rec.start();
  }

  async function finish() {
    if (finished) return;
    finished = true;
    clearInterval(check);
    vad?.stop();
    onLevel?.(0);
    if (rec) {
      // Nothing pending (every result is final): stop at once. Otherwise give recognition a
      // moment to turn the last words into final text.
      const pendingWords = Boolean(interimText.trim());
      try {
        aborted || !pendingWords ? rec.abort() : rec.stop();
      } catch {
        /* ignore */
      }
      await Promise.race([recEnded, new Promise((r) => setTimeout(r, pendingWords ? 900 : 150))]);
    }
    const audioBlob = recording ? await recording.stop() : null;
    const text = aborted ? '' : currentText();
    resolveDone({
      text,
      confidence: confidences.length ? confidences.reduce((a, b) => a + b, 0) / confidences.length : null,
      audioBlob,
      durationMs: performance.now() - t0,
      responseMs:vad?.responseMs, speechMs:vad?.speechMs,
      heardSpeech: vad ? vad.heardSpeech : Boolean(text),
      aborted,
      abortReason,
      noise,
      error: sttError,
    });
  }

  const check = setInterval(() => {
    const now = performance.now();
    const text = currentText();
    const hasText = Boolean(text);
    const need = useStt ? silenceNeeded(text, silenceEndMs) : silenceEndMs;
    const vadOver = Boolean(vad) && vad.silentForMs >= need;
    // Recognition has words and nothing new for a while (and the mic isn't hearing speech —
    // unless it's been long enough that the "speech" is probably background noise).
    const sinceWords = now - lastResultAt;
    const sttQuiet = hasText && sinceWords >= need + 300 && (!vad?.speaking || sinceWords >= need + 2500);
    // Sound but no words (noise, or speech recognition couldn't make it out).
    const noiseOnly = useStt && vad && !hasText && vad.heardSpeech && vad.silentForMs >= silenceEndMs + 1000;
    // Quick end: recognition has marked the whole sentence final, it isn't short or unfinished
    // ("and…", "because…"), and the mic has been quiet for a moment. Saves ~1 s per turn.
    const quick =
      useStt && hasText && !interimText.trim() && !vad?.speaking && need === silenceEndMs &&
      (!vad?.heardSpeech || vad.silentForMs >= QUICK_END_MS) && sinceWords >= QUICK_END_MS;
    const over = useStt ? (vadOver && hasText) || sttQuiet || quick : vadOver;
    if (noiseOnly) {
      noise = true;
      finish();
    } else if (over || now - t0 > (record ? 27000 : MAX_TURN_MS)) finish();
  }, 100);

  try {
    startRecognition();
  } catch {
    sttError = 'start-failed';
    void finish();
  }

  return {
    done,
    // "Done talking": end the turn now and keep what was said.
    finishNow() {
      if (currentText() || (!useStt && recording)) finish();
    },
    // Has the person made any sound or said any words yet? (for silence prompts)
    heard() {
      return Boolean(currentText()) || Boolean(vad?.heardSpeech);
    },
    abort(reason = null) {
      aborted = true;
      abortReason = reason;
      finish();
    },
  };
}
