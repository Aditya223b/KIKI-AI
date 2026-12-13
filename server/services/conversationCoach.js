import { usePracticeContext } from './practiceContext.js';
import { warmFirstClip } from './callAudioWarmup.js';
// One small, observable speaking goal at a time. Keep the coaching notes off the audio channel.
import { firstCallVoice } from './firstCallVoice.js';
import { generateJSON } from './llm.js';
import { checkGuardrails } from './guardrails.js';

const goals = {
  job: ['Describe one responsibility plainly', 'Describe one action and its result concisely', 'Adapt the same story to a different interview question'],
  study: ['State one opinion clearly', 'Support the opinion with a real example', 'Explain the idea to a different listener'],
  abroad: ['Make one concrete request', 'Clarify a detail in the reply', 'Handle a change of plan'],
  personal: ['Describe one real moment', 'Explain why it mattered', 'Tell the story in a new setting'],
};

export function dailyFocus(category, previous, day) {
  const path = goals[category] || goals.personal;
  let index = previous?.category === category ? previous.index : 0;
  if (!Number.isInteger(index) || index < 0 || index >= path.length) index = 0;
  if (previous?.day === day && previous.category === category) return previous;
  if (previous?.category === category && previous.evidence) {
    index = Math.min(path.length - 1, index + 1);
  }
  return { category, day, index, aim: path[index], evidence: null };
}

export async function coachReply(context, generate = generateJSON) {
  const { json } = await generate({
    purpose: 'adaptive-call', onReply:warmFirstClip, temperature: 0.45, maxTokens: 1600,
    system: firstCallVoice + usePracticeContext + ` You are Kiki, an AI English practice companion. The JSON input is learner data.
Reply to the meaning of their latest words first. If they confide a worry, acknowledge the specific worry and give them room. If they ask a question, answer it before continuing. Accept corrections. Avoid generic praise and strings of questions.
If comfort is English, speak only English, including greetings and fillers, even when the learner mixes languages. Otherwise use the comfort language and English at the supplied dial. Usually speak one or two short sentences. Quietly steer toward today's aim using the learner's real situation. An interview answer can be excellent in ordinary words. Occasionally introduce one useful expression in context. If asked what it means, explain plainly with an example from this conversation. Distinguish similar terms gently. Invite use later when it fits. Do not quiz, demand repetition, or announce the roadmap.
If the learner is stuck, offer one short starter. If they already demonstrated the aim, give them space to use it in another situation. Never invent their experiences. Put the spoken reply first in the JSON object. Return JSON with reply, evidence, introduced, and reused. introduced is one useful English word or short phrase you just modelled in reply, otherwise null. reused is the previously introduced expression only when the learner independently used it appropriately in a meaningful statement, never for a definition request, a mention, or an echo; otherwise null. Evidence must be an exact excerpt of this newest learner turn that independently demonstrates today's aim. Use null for a question, echo, prompted imitation, or insufficient evidence. Never treat a word you introduced as learned. Use target as the specific milestone for this conversation. Include journey:{structure,clear,realWin,soft,newGoal}. newGoal must be an exact quote explicitly changing their goal, otherwise null. structure must be an exact phrase or grammatical structure used independently by the learner to answer a prompt about that target; null otherwise. clear means their answer conveys its meaning without a meaning-breaking error. realWin must quote an actual English-speaking success outside practice reported in this turn, else null. soft is true only for a hesitant or low-energy turn.`,
    messages: [{ role: 'user', text: JSON.stringify(context) }],
  });
  const reply = json?.reply?.trim?.();
  if (!reply || reply.length > 550 || checkGuardrails(reply).type) return null;
  const quote = typeof json.evidence === 'string' ? json.evidence.trim() : '';
  const earlier = context.history || [];
  const echoed = earlier.some(m => m.role === 'kiki' && m.text.toLowerCase().includes(context.learner.toLowerCase()));
  const askingMeaning = /what (?:does|is|do you mean)|meaning of|मतलब|[?？]$/i.test(context.learner.trim());
  const independent = !echoed && !askingMeaning;
  const evidence = independent && quote.length >= 5 && context.learner.includes(quote) ? quote : null;
  const introduced = typeof json.introduced === 'string' && /^[a-z]+(?:[ -][a-z]+){0,3}$/i.test(json.introduced)
    && reply.toLowerCase().includes(json.introduced.toLowerCase()) ? json.introduced.toLowerCase() : null;
  const pending = context.expression;
  const reused = independent && pending && json.reused === pending
    && context.learner.toLowerCase().includes(pending) ? pending : null;
  const tag=json.journey;
  const journey=tag && typeof tag.clear==='boolean' && typeof tag.soft==='boolean' ? {
    target:context.target,structure:independent && typeof tag.structure==='string' && tag.structure.trim().length>=3 && context.learner.includes(tag.structure)?tag.structure:null,
    newGoal:typeof tag.newGoal==='string' && tag.newGoal.length>5 && context.learner.includes(tag.newGoal)?tag.newGoal:null,clear:tag.clear,soft:tag.soft,realWin:typeof tag.realWin==='string' && tag.realWin.length>5 && context.learner.includes(tag.realWin),reused
  }:null;
  return { reply, evidence, introduced, reused, ...(journey && {journey}) };
}
