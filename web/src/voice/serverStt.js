// Fallback for phones whose browser has no working speech recognition (iPhone Safari
// without dictation, some Android browsers): record the turn and let the Kiki server
// transcribe it with Sarvam. Mentor calls only.
export const canRecord = () => typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);

// Does this server transcribe recordings? (No Sarvam key → 503 → typed replies instead.)
export async function serverSttReady() {
  if (!canRecord()) return false;
  try {
    return (await fetch('/mentor-api/stt', { credentials: 'same-origin' })).status === 204;
  } catch {
    return false;
  }
}

export async function transcribeTurn(blob, callId) {
  const res = await fetch('/mentor-api/stt?callId=' + encodeURIComponent(callId), {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': (blob.type || 'audio/webm').split(';')[0] }, body: blob,
  });
  if (!res.ok) throw Object.assign(new Error('Speech-to-text HTTP ' + res.status), { status: res.status });
  return (await res.json()).text || '';
}
