// Microphone + simple energy VAD (voice activity detection) + MediaRecorder.
// Used on the call screen to show your mic level and to end your turn after
// SILENCE_END_MS of silence following speech. The recording (webm/opus) is what
// Phase 4 sends to Sarvam speech-to-text.

export const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

export async function openMic() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  // iPhone Safari can leave resume() pending outside a tap: don't wait on it forever.
  if (ctx.state === 'suspended') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1000))]).catch(() => {});
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);

  return {
    stream, context:ctx, source,
    // Root-mean-square loudness of the latest audio frame (0 … ~0.5).
    level() {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      return Math.sqrt(sum / buf.length);
    },
    close() {
      stream.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => {});
    },
  };
}

// Watches mic loudness. Calibrates to the room's background noise for the first ~400 ms,
// then reports speech start and "silence after speech" lasting silenceEndMs.
export function createVad(mic, { silenceEndMs = 1200, onLevel } = {}) {
  const FRAME_MS = 50;
  const startedAt = performance.now();
  const calib = [];
  let floor = 0.01;
  let threshold = 0.02;
  let loudFrames = 0;
  let speaking = false;
  let heardSpeech = false;
  let firstVoiceMs = null, lastVoiceMs = null;
  let silentSince = null;

  const state = {
    get responseMs() { return firstVoiceMs; },
    get speechMs() { return heardSpeech ? lastVoiceMs-firstVoiceMs : null; },
    get heardSpeech() {
      return heardSpeech;
    },
    get speaking() {
      return speaking;
    },
    // How long it has been quiet since the person last spoke (0 while speaking / before speech).
    get silentForMs() {
      return heardSpeech && silentSince !== null ? performance.now() - silentSince : 0;
    },
    // True once there has been speech and then silenceEndMs of quiet.
    get turnOver() {
      return heardSpeech && silentSince !== null && performance.now() - silentSince >= silenceEndMs;
    },
    stop() {
      clearInterval(timer);
    },
  };

  const timer = setInterval(() => {
    const rms = mic.level();
    const t = performance.now() - startedAt;
    if (t < 400) {
      calib.push(rms);
      if (calib.length >= 4) {
        const sorted = [...calib].sort((a, b) => a - b);
        floor = sorted[Math.floor(sorted.length * 0.3)];
        threshold = Math.min(0.08, Math.max(0.012, floor * 3));
      }
    } else if (!speaking && rms < threshold) {
      // Slowly follow changes in background noise.
      floor = floor * 0.97 + rms * 0.03;
      threshold = Math.min(0.08, Math.max(0.012, floor * 3));
    }

    if (rms > threshold) {
      loudFrames += 1;
      if (loudFrames >= 3) {
        speaking = true; // 150 ms of sound = speech
        firstVoiceMs ??= Math.round(t);
        lastVoiceMs = Math.round(t);
        heardSpeech = true;
      }
      silentSince = null;
    } else {
      loudFrames = 0;
      if (rms < threshold * 0.75) {
        if (speaking) speaking = false;
        if (heardSpeech && silentSince === null) silentSince = performance.now();
      }
    }
    onLevel?.(Math.min(1, rms / (threshold * 4)));
  }, FRAME_MS);

  return state;
}

// Records the mic as webm/opus until stop() → Promise<Blob|null>.
export function startRecording(mic) {
  if (!mic || typeof MediaRecorder === 'undefined') return { stop: async () => null };
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported?.(t));
  let rec;
  try {
    rec = new MediaRecorder(mic.stream, type ? { mimeType: type } : undefined);
  } catch {
    return { stop: async () => null };
  }
  const chunks = [];
  rec.ondataavailable = (e) => e.data?.size && chunks.push(e.data);
  rec.start(250);
  return {
    stop: () =>
      new Promise((resolve) => {
        if (rec.state === 'inactive') return resolve(chunks.length ? new Blob(chunks, { type: rec.mimeType }) : null);
        rec.onstop = () => resolve(chunks.length ? new Blob(chunks, { type: rec.mimeType }) : null);
        try {
          rec.stop();
        } catch {
          resolve(null);
        }
      }),
  };
}
