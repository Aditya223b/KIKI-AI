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

export async function transcribeTurn(blob, callId, turn) {
  const res = await fetch('/mentor-api/stt?callId=' + encodeURIComponent(callId)+(turn?'&reply=1':''), {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': (blob.type || 'audio/webm').split(';')[0], ...(turn && {
      'x-kiki-turn':turn.id,'x-kiki-version':String(turn.version),
      'x-kiki-interrupted':turn.interrupted?'1':'0',
      ...(Number.isFinite(turn.responseMs) && {'x-kiki-response-ms':String(turn.responseMs)}),
      ...(Number.isFinite(turn.speechMs) && {'x-kiki-speech-ms':String(turn.speechMs)})
    }) }, body: blob,
  });
  if (!res.ok) throw Object.assign(new Error('Speech-to-text HTTP ' + res.status), { status: res.status });
  const body=await res.json();
  return turn ? body : body.text || '';
}
