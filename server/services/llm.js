// LLM provider adapter: Gemini, OpenAI or Anthropic, chosen by LLM_PROVIDER.
// generateJSON() asks for a JSON object, parses it (one retry on bad JSON, as in the plan),
// and counts every request in llm_usage.
import { readCallStream } from './claudeCallStream.js';
import { config } from '../config.js';
import { recordRequest, dailyLimitReached } from './usage.js';

const TIMEOUT_MS = 15000;

export class LlmError extends Error {
  constructor(message, { status, rateLimited = false, retryAfterMs = null } = {}) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    // Only a *daily* quota counts as "used up". Per-minute limits are waited out instead.
    this.perMinute = rateLimited && /per ?minute|PerMinute|RPM/i.test(message);
    this.rateLimited = rateLimited && !this.perMinute;
  }
}

// "Please retry in 2.63s" / RetryInfo "retryDelay": "2s" → milliseconds
function retryDelayMs(data, text) {
  const info = data?.error?.details?.find((d) => d.retryDelay)?.retryDelay;
  const m = String(info || text || '').match(/retry in ([\d.]+)s|^([\d.]+)s$/i);
  return m ? Math.ceil(Number(m[1] || m[2]) * 1000) : null;
}

export async function post(url, headers, body, deadline, onReply) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deadline ? Math.max(1,deadline-Date.now()) : TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (onReply && res.ok) return await readCallStream(res.body,onReply);
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      /* non-JSON error page */
    }
    if (!res.ok) {
      const msg = data?.error?.message || text.slice(0, 300) || `HTTP ${res.status}`;
      // Google's generic "exceeded your quota" message hides which limit it was: the details say.
      const detail = JSON.stringify(data?.error?.details || '');
      const perMinute = /PerMinute|per minute/i.test(detail) ? ' (per minute)' : '';
      throw new LlmError(msg + perMinute, { status: res.status, rateLimited: res.status === 429, retryAfterMs: res.status === 429 ? retryDelayMs(data, msg) : null });
    }
    return data;
  } catch (e) {
    if (e instanceof LlmError) throw e;
    throw new LlmError(e.name === 'AbortError' ? 'timeout' : e.message);
  } finally {
    clearTimeout(timer);
  }
}

// Merge consecutive messages from the same speaker (some APIs require alternating turns).
function alternate(messages) {
  const out = [];
  for (const m of messages) {
    if (!m.text) continue;
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.text += '\n' + m.text;
    else out.push({ ...m });
  }
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', text: '(The call connected.)' });
  return out;
}

// ---- Providers. Each returns { text, inputTokens, outputTokens }. ----
const providers = {
  async gemini({ system, messages, schema, temperature, maxTokens, deadline }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.llm.model)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: alternate(messages).map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] })),
      generationConfig: {
        temperature,
        maxOutputTokens: maxTokens,
        responseMimeType: 'application/json',
        ...(schema ? { responseJsonSchema: schema } : {}),
        thinkingConfig: { thinkingLevel: 'MINIMAL' }, // lowest latency for a live call
      },
    };
    let data;
    try {
      data = await post(url, { 'x-goog-api-key': config.llm.apiKey }, body,deadline);
    } catch (e) {
      // Older/other models may not accept thinkingLevel: retry once without it.
      if (e.status === 400 && /thinking/i.test(e.message)) {
        delete body.generationConfig.thinkingConfig;
        countRequest({ ok: false });
        data = await post(url, { 'x-goog-api-key': config.llm.apiKey }, body,deadline);
      } else throw e;
    }
    const cand = data?.candidates?.[0];
    const text = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
    if (!text && cand?.finishReason) throw new LlmError(`no text (finishReason ${cand.finishReason})`);
    const u = data?.usageMetadata || {};
    return { text, inputTokens: u.promptTokenCount || 0, outputTokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) };
  },

  async openai({ system, messages, temperature, maxTokens, deadline }) {
    const data = await post(
      'https://api.openai.com/v1/chat/completions',
      { Authorization: `Bearer ${config.llm.apiKey}` },
      {
        model: config.llm.model,
        temperature,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, ...alternate(messages).map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text }))],
      },deadline,
    );
    return {
      text: data?.choices?.[0]?.message?.content || '',
      inputTokens: data?.usage?.prompt_tokens || 0,
      outputTokens: data?.usage?.completion_tokens || 0,
    };
  },

  async anthropic({ system, messages, temperature, maxTokens, deadline, onReply, purpose }) {
    const data = await post(
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': config.llm.apiKey, 'anthropic-version': '2023-06-01' },
      {
        model: config.llm.model,
        max_tokens: maxTokens,
        ...(onReply && {stream:true}),
        ...((onReply || ['learner context','learner memory'].includes(purpose)) && /^claude-haiku-5-5/.test(config.llm.model) && {thinking:{type:'disabled'},output_config:{effort:'low'}}),
        ...(/^claude-haiku-5-5/.test(config.llm.model) ? {} : { temperature }),
        system,
        messages: alternate(messages).map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text })),
      },deadline,onReply,
    );
    return {
      text: (data?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''),
      inputTokens: data?.usage?.input_tokens || 0,
      outputTokens: data?.usage?.output_tokens || 0,
    };
  },
};

function countRequest({ ok, rateLimited = false, inputTokens = 0, outputTokens = 0 }) {
  return recordRequest({ provider: config.llm.provider, model: config.llm.model, ok, rateLimited, inputTokens, outputTokens });
}

// Pull a JSON object out of a reply (tolerates ```json fences or text around it).
export function parseJsonLoose(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a !== -1 && b > a) {
      try {
        return JSON.parse(t.slice(a, b + 1));
      } catch {
        /* fall through */
      }
    }
  }
  return null;
}

/**
 * Ask the configured LLM for a JSON object.
 * @param {object} o
 * @param {string} o.system   system prompt
 * @param {{role:'user'|'kiki', text:string}[]} o.messages  conversation, oldest first
 * @param {object} [o.schema] JSON schema (used natively by Gemini)
 * @param {string} o.purpose  label for logs ("call reply", "greeting", "onboarding")
 * @returns {Promise<{ json: object|null, raw: string }>}
 */
export async function generateJSON({ system, messages, schema, purpose, onReply, maxTokens = 400, temperature = config.llm.temperature }) {
  if (!config.llm.enabled) throw new LlmError('LLM key not set');
  if (dailyLimitReached()) throw new LlmError('LLM_DAILY_LIMIT reached', { rateLimited: true });
  const call = providers[config.llm.provider];
  const interactive=['call-onboarding','adaptive-call','mentor-pattern'].includes(purpose);
  const deadline=interactive ? Date.now()+6000 : null;
  let raw = '';
  for (let attempt = 1; attempt <= (interactive?1:2); attempt++) {
    const t0 = Date.now();
    let out;
    try {
      out = await call({ system, messages, schema, temperature, maxTokens, deadline, onReply, purpose });
    } catch (e) {
      const today = countRequest({ ok: false, rateLimited: e.rateLimited });
      console.warn(`[llm] ${config.llm.provider} ${purpose} failed (${e.status || ''} ${e.message.slice(0, 160)}) · ${today} requests today`);
      // Per-minute limit with a short wait: wait it out and try once more.
      if (!interactive && e.perMinute && attempt === 1 && (e.retryAfterMs ?? 3000) <= 8000) {
        await new Promise((r) => setTimeout(r, (e.retryAfterMs ?? 3000) + 200));
        continue;
      }
      // "Model overloaded" (500/503) is usually gone a moment later: try once more.
      if (!interactive && (e.status === 503 || e.status === 500) && attempt === 1) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      throw e;
    }
    const today = countRequest({ ok: true, inputTokens: out.inputTokens, outputTokens: out.outputTokens });
    const limit = config.llm.dailyLimit ? `/${config.llm.dailyLimit}` : '';
    console.log(`[llm] ${config.llm.provider} ${config.llm.model} · ${purpose} · ${Date.now() - t0} ms · ${out.inputTokens} in / ${out.outputTokens} out · ${today}${limit} requests today`);
    raw = out.text;
    const json = parseJsonLoose(raw);
    if (json && typeof json === 'object') return { json, raw };
    console.warn(`[llm] ${purpose}: reply wasn't valid JSON${attempt === 1 ? ', retrying once' : ''}`);
  }
  return { json: null, raw };
}
