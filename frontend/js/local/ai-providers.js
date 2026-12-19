// Тонкие клиенты Claude Messages API и OpenAI Chat Completions (через fetch, без SDK).
const config = { anthropicBase: 'https://api.anthropic.com', openaiBase: 'https://api.openai.com' };
const httpError = (status, message) => Object.assign(new Error(message), { status });
const scrub = (text, secrets = []) => {
  let out = String(text ?? '');
  for (const s of secrets) if (s && s.length > 8) out = out.split(s).join('***');
  return out.replace(/(sk-[A-Za-z0-9_-]{10,}|sk-ant-[A-Za-z0-9_-]{10,})/g, '***');
};
const CLAUDE_HEADERS = (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true', 'content-type': 'application/json' });

const FALLBACK = {
  claude: [
    { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
    { id: 'claude-opus-4-5', name: 'Claude Opus 4.5' },
    { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5' },
  ],
  openai: [
    { id: 'gpt-4.1', name: 'gpt-4.1' },
    { id: 'gpt-4o', name: 'gpt-4o' },
    { id: 'gpt-4o-mini', name: 'gpt-4o-mini' },
  ],
};

async function call(url, opts, key, timeoutMs = 120000, signal) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  if (signal) signal.addEventListener('abort', () => ctl.abort(), { once: true });
  try {
    const res = await fetch(url, { ...opts, signal: ctl.signal });
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try { const j = JSON.parse(text); msg = j.error?.message || j.message || text; } catch { /* raw */ }
      const hint = res.status === 401 ? ' (неверный API-ключ)' : res.status === 429 ? ' (лимит запросов или нет средств на счёте)' : '';
      throw httpError(res.status === 401 ? 401 : 502, `${scrub(String(msg).slice(0, 400), [key])}${hint}`);
    }
    return JSON.parse(text);
  } catch (e) {
    if (e.name === 'AbortError') throw httpError(504, signal?.aborted ? 'Отменено' : 'Нейросеть не ответила вовремя');
    if (e.status) throw e;
    throw httpError(502, `Не удалось связаться с API (нет интернета или запрос заблокирован): ${scrub(e.message, [key])}`);
  } finally { clearTimeout(timer); }
}

export async function listModels(provider, key) {
  if (!key) return { models: FALLBACK[provider], warning: 'Ключ не указан — показан стандартный список' };
  try {
    if (provider === 'claude') {
      const j = await call(`${config.anthropicBase}/v1/models?limit=100`, { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } }, key, 20000);
      const models = (j.data || []).map((m) => ({ id: m.id, name: m.display_name || m.id }));
      return { models: models.length ? models : FALLBACK.claude };
    }
    const j = await call(`${config.openaiBase}/v1/models`, { headers: { Authorization: `Bearer ${key}` } }, key, 20000);
    const models = (j.data || []).map((m) => m.id).filter((id) => /^(gpt-|o\d|chatgpt)/.test(id) && !/(audio|realtime|image|tts|transcribe|search|embedding|instruct|moderation)/.test(id))
      .sort().map((id) => ({ id, name: id }));
    return { models: models.length ? models : FALLBACK.openai };
  } catch (e) {
    return { models: FALLBACK[provider], warning: e.message };
  }
}

export async function testConnection(provider, model, key) {
  if (!key) throw httpError(400, 'Укажите API-ключ');
  if (provider === 'claude') {
    await call(`${config.anthropicBase}/v1/messages`, {
      method: 'POST', headers: CLAUDE_HEADERS(key),
      body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'Ответь одним словом: ок' }] }),
    }, key, 30000);
  } else {
    await call(`${config.openaiBase}/v1/chat/completions`, {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Ответь одним словом: ок' }], max_completion_tokens: 16 }),
    }, key, 30000);
  }
  return { ok: true, message: `Подключение к ${provider === 'claude' ? 'Claude' : 'OpenAI'} работает, модель «${model}» отвечает` };
}

// ---- Адаптеры для цикла агента: единый интерфейс ----
// step(): -> { text, toolCalls:[{id,name,input}] } ; addToolResults(results) где result = {id, name, text, images:[{mime,b64}]}
export function createAdapter(provider, { key, model, system, tools, history, signal }) {
  if (provider === 'claude') {
    const messages = history.map((m) => ({ role: m.role, content: m.content }));
    const toolDefs = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema }));
    return {
      async step() {
        const j = await call(`${config.anthropicBase}/v1/messages`, {
          method: 'POST', headers: CLAUDE_HEADERS(key),
          body: JSON.stringify({ model, max_tokens: 8000, system, tools: toolDefs, messages }),
        }, key, 180000, signal);
        messages.push({ role: 'assistant', content: j.content });
        const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
        const toolCalls = (j.content || []).filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input || {} }));
        return { text, toolCalls };
      },
      addToolResults(results) {
        messages.push({
          role: 'user',
          content: results.map((r) => ({
            type: 'tool_result', tool_use_id: r.id,
            content: [{ type: 'text', text: r.text }, ...(r.images || []).map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mime, data: im.b64 } }))],
          })),
        });
      },
    };
  }
  const messages = [{ role: 'system', content: system }, ...history.map((m) => ({ role: m.role, content: m.content }))];
  const toolDefs = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }));
  return {
    async step() {
      const j = await call(`${config.openaiBase}/v1/chat/completions`, {
        method: 'POST', headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages, tools: toolDefs }),
      }, key, 180000, signal);
      const msg = j.choices?.[0]?.message || {};
      messages.push(msg);
      const toolCalls = (msg.tool_calls || []).map((c) => {
        let input = {};
        try { input = JSON.parse(c.function.arguments || '{}'); } catch { input = { __parseError: true }; }
        return { id: c.id, name: c.function.name, input };
      });
      return { text: (msg.content || '').trim(), toolCalls };
    },
    addToolResults(results) {
      for (const r of results) messages.push({ role: 'tool', tool_call_id: r.id, content: r.text });
      const imgs = results.flatMap((r) => r.images || []);
      if (imgs.length) {
        messages.push({ role: 'user', content: [{ type: 'text', text: 'Кадры, которые ты запросил:' }, ...imgs.map((im) => ({ type: 'image_url', image_url: { url: `data:${im.mime};base64,${im.b64}` } }))] });
      }
    },
  };
}
