import { readFile } from 'node:fs/promises';
import { synthesize, ttsEnabled } from './tts.js';
import { checkGuardrails } from './guardrails.js';
import { isSensitive } from './sensitive.js';

// Match the first playable clip in CallScreen. Only the final accepted turn
// can start playback. An unused prediction stays in the ordinary TTS cache.
export function warmFirstClip(text) {
  if(!text || !ttsEnabled() || text.length>550 || isSensitive(text) || checkGuardrails(text).type) return;
  const first=text.length>90 && text.match(/^(.{8,}?[.!?।])\s+/);
  const clip=first ? first[1] : text;
  return synthesize(clip).then(file=>({file,clip}),()=>null);
}

export async function replyAudio(job) {
  if(!job) return null;
  let timer;
  try {
    const audio=await Promise.race([job,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1600);})]);
    if(!audio) return null;
    const bytes=await readFile(audio.file);
    return bytes.length<=384000 ? {text:audio.clip,base64:bytes.toString('base64')} : null;
  } catch { return null; }
  finally { clearTimeout(timer); }
}
