import { runChat } from './ollama.js';
import { redact } from './safety.js';
import { getSettings } from './settings.js';

// One-shot questions to the local model, for skills (summaries, extraction,
// naming). Everything sent is scrubbed of secrets first.

export async function askAI(userId, prompt, { system, json = false, model, signal } = {}) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: redact(userId, prompt) });
  const reply = await runChat({ model: model || getSettings(userId).defaultModel, messages, format: json ? 'json' : undefined, signal });
  const text = String(reply.content || '').trim();
  return json ? parseJson(text) : text;
}

/** Models wrap JSON in prose or code fences now and then: dig it out. */
export function parseJson(text) {
  const s = String(text || '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  try {
    return JSON.parse(s);
  } catch {
    const m = s.match(/[[{][\s\S]*[\]}]/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        /* fall through */
      }
    }
    throw new Error('The model did not answer in the expected format. Try again or use a bigger model.');
  }
}
