import { synthesize, ttsEnabled } from './tts.js';
import { checkGuardrails } from './guardrails.js';
import { isSensitive } from './sensitive.js';

// Match the first playable clip in CallScreen. Only the final accepted turn
// can start playback. An unused prediction stays in the ordinary TTS cache.
export function warmFirstClip(text) {
  if(!text || !ttsEnabled() || text.length>550 || isSensitive(text) || checkGuardrails(text).type) return;
  const first=text.length>90 && text.match(/^(.{8,}?[.!?।])\s+/);
  void synthesize(first ? first[1] : text).catch(()=>{});
}
