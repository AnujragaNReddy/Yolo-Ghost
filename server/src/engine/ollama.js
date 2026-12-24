import { OLLAMA_URL } from '../config.js';

// Local models through Ollama (https://ollama.com). Nothing leaves this computer.

async function call(path, body, { timeout = 300000, signal } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new Error('The model took too long to answer.')), timeout);
  const onAbort = () => ctl.abort(signal.reason);
  signal?.addEventListener('abort', onAbort);
  try {
    const res = await fetch(`${OLLAMA_URL}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.error || `Ollama error ${res.status}`;
      if (/not found/i.test(msg) && body?.model) throw new Error(`Model "${body.model}" is not installed. Run: ollama pull ${body.model}`);
      throw new Error(msg);
    }
    return data;
  } catch (e) {
    if (e?.cause?.code === 'ECONNREFUSED' || /fetch failed/i.test(e?.message)) {
      throw new Error(`Ollama is not running at ${OLLAMA_URL}. Install it from ollama.com and start it.`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function status() {
  try {
    const [{ version }, { models = [] }] = await Promise.all([call('/api/version', null, { timeout: 3000 }), call('/api/tags', null, { timeout: 3000 })]);
    return { running: true, version, url: OLLAMA_URL, models: models.map((m) => ({ name: m.name, size: m.size, family: m.details?.family })) };
  } catch (e) {
    return { running: false, url: OLLAMA_URL, error: e.message, models: [] };
  }
}

/** One chat turn. Returns { content, toolCalls: [{ name, arguments }] }. */
export async function chat({ model, messages, tools, format, signal }) {
  const data = await call('/api/chat', { model, messages, tools: tools?.length ? tools : undefined, format, stream: false, options: { temperature: 0.2 } }, { signal });
  const m = data.message || {};
  return {
    content: m.content || '',
    toolCalls: (m.tool_calls || []).map((c) => ({
      name: c.function?.name,
      arguments: typeof c.function?.arguments === 'string' ? safeJson(c.function.arguments) : c.function?.arguments || {},
    })),
    raw: m,
  };
}

const safeJson = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
};

// Tests swap in a stand-in model.
let override = null;
export const setChatOverride = (fn) => {
  override = fn;
};
export const runChat = (args) => (override ? override(args) : chat(args));
