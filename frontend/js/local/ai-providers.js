// Клиенты нейросетей, работающие прямо из приложения (без сервера, без SDK):
// Claude (Anthropic Messages API) и всё OpenAI-совместимое: OpenAI, Google Gemini, DeepSeek, любой свой адрес.

export const PROVIDERS = {
  claude: {
    label: 'Claude (Anthropic)', kind: 'claude', base: 'https://api.anthropic.com', vision: true,
    keyHint: 'sk-ant-…', keyUrl: 'https://console.anthropic.com/settings/keys',
    fallback: [['claude-sonnet-4-5', 'Claude Sonnet 4.5'], ['claude-opus-4-5', 'Claude Opus 4.5'], ['claude-haiku-4-5', 'Claude Haiku 4.5']],
  },
  openai: {
    label: 'OpenAI (ChatGPT)', kind: 'openai', base: 'https://api.openai.com/v1', vision: true,
    keyHint: 'sk-…', keyUrl: 'https://platform.openai.com/api-keys',
    fallback: [['gpt-4.1', 'gpt-4.1'], ['gpt-4o', 'gpt-4o'], ['gpt-4o-mini', 'gpt-4o-mini']],
  },
  gemini: {
    label: 'Google Gemini (есть бесплатный лимит)', kind: 'openai', base: 'https://generativelanguage.googleapis.com/v1beta/openai', vision: true, geminiSchema: true,
    keyHint: 'AIza…', keyUrl: 'https://aistudio.google.com/apikey', free: true,
    fallback: [['gemini-2.5-flash', 'Gemini 2.5 Flash'], ['gemini-2.5-pro', 'Gemini 2.5 Pro'], ['gemini-2.0-flash', 'Gemini 2.0 Flash']],
  },
  deepseek: {
    label: 'DeepSeek (очень дёшево)', kind: 'openai', base: 'https://api.deepseek.com', vision: false, corsBlocked: true,
    keyHint: 'sk-…', keyUrl: 'https://platform.deepseek.com/api_keys',
    fallback: [['deepseek-chat', 'DeepSeek Chat (V3)'], ['deepseek-reasoner', 'DeepSeek Reasoner']],
  },
  custom: {
    label: 'Другой (OpenAI-совместимый адрес)', kind: 'openai', base: '', vision: false,
    keyHint: 'ключ сервиса', keyUrl: '', fallback: [],
  },
};
export const PROVIDER_IDS = Object.keys(PROVIDERS);

const httpError = (status, message) => Object.assign(new Error(message), { status });
const scrub = (text, secrets = []) => {
  let out = String(text ?? '');
  for (const s of secrets) if (s && s.length > 8) out = out.split(s).join('***');
  return out.replace(/(sk-[A-Za-z0-9_-]{10,}|sk-ant-[A-Za-z0-9_-]{10,}|AIza[A-Za-z0-9_-]{20,})/g, '***');
};

const nativeHttp = () => {
  const c = typeof window !== 'undefined' ? window.Capacitor : null;
  return c && c.isNativePlatform && c.isNativePlatform() && c.Plugins && c.Plugins.CapacitorHttp ? c.Plugins.CapacitorHttp : null;
};

function baseOf(provider, baseUrl) {
  const p = PROVIDERS[provider];
  if (!p) throw httpError(400, 'Неизвестный провайдер');
  let b = provider === 'custom' ? String(baseUrl || '').trim() : p.base;
  if (!b) throw httpError(400, 'Укажите адрес API (например, https://openrouter.ai/api/v1)');
  if (!/^https?:\/\//i.test(b)) b = `https://${b}`;
  return b.replace(/\/+$/, '');
}

function authHeaders(provider, key) {
  return provider === 'claude'
    ? { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true', 'content-type': 'application/json' }
    : { Authorization: `Bearer ${key}`, 'content-type': 'application/json' };
}

// Запрос: в APK — нативный HTTP (CORS не мешает), в браузере — fetch.
async function call(provider, url, { method = 'GET', headers = {}, body } = {}, key, timeoutMs = 120000, signal) {
  const p = PROVIDERS[provider];
  const hint = (status) => (status === 401 || status === 403 ? ' (неверный или не активный API-ключ)' : status === 429 ? ' (лимит запросов исчерпан или нет средств на счёте)' : status === 402 ? ' (недостаточно средств на счёте)' : '');
  const fail = (status, raw) => {
    let msg = raw;
    try { const j = typeof raw === 'string' ? JSON.parse(raw) : raw; msg = j.error?.message || j[0]?.error?.message || j.message || (typeof raw === 'string' ? raw : JSON.stringify(raw)); } catch { /* raw */ }
    return httpError(status === 401 ? 401 : 502, `${scrub(String(msg).slice(0, 400), [key])}${hint(status)}`);
  };
  const http = nativeHttp();
  if (signal?.aborted) throw httpError(504, 'Отменено');
  if (http) {
    let r;
    try {
      r = await http.request({ url, method, headers, data: body ? JSON.parse(body) : undefined, readTimeout: timeoutMs, connectTimeout: 30000, responseType: 'json' });
    } catch (e) { throw httpError(502, `Не удалось связаться с API (нет интернета?): ${scrub(e?.message || e, [key])}`); }
    if (signal?.aborted) throw httpError(504, 'Отменено');
    if (r.status < 200 || r.status >= 300) throw fail(r.status, r.data);
    return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  if (signal) signal.addEventListener('abort', () => ctl.abort(), { once: true });
  try {
    const res = await fetch(url, { method, headers, body, signal: ctl.signal });
    const text = await res.text();
    if (!res.ok) throw fail(res.status, text);
    return JSON.parse(text);
  } catch (e) {
    if (e.name === 'AbortError') throw httpError(504, signal?.aborted ? 'Отменено' : 'Нейросеть не ответила вовремя');
    if (e.status) throw e;
    const cors = p?.corsBlocked ? ` ${p.label.split(' ')[0]} не разрешает запросы напрямую из браузера — используйте приложение (APK) или выберите Gemini/OpenAI/Claude.` : '';
    throw httpError(502, `Не удалось связаться с API (нет интернета или запрос заблокирован).${cors}`);
  } finally { clearTimeout(timer); }
}

export async function listModels(provider, key, baseUrl) {
  const p = PROVIDERS[provider];
  const fallback = p.fallback.map(([id, name]) => ({ id, name }));
  if (!key) return { models: fallback, warning: 'Ключ не указан — показан стандартный список' };
  try {
    const base = baseOf(provider, baseUrl);
    if (p.kind === 'claude') {
      const j = await call(provider, `${base}/v1/models?limit=100`, { headers: authHeaders(provider, key) }, key, 20000);
      const models = (j.data || []).map((m) => ({ id: m.id, name: m.display_name || m.id }));
      return { models: models.length ? models : fallback };
    }
    const j = await call(provider, `${base}/models`, { headers: authHeaders(provider, key) }, key, 20000);
    let ids = (j.data || j.models || []).map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean);
    if (provider === 'openai') ids = ids.filter((id) => /^(gpt-|o\d|chatgpt)/.test(id) && !/(audio|realtime|image|tts|transcribe|search|embedding|instruct|moderation)/.test(id));
    if (provider === 'gemini') ids = ids.filter((id) => /^gemini/.test(id) && !/(embedding|aqa|imagen|veo|tts|image|live|audio)/.test(id));
    ids = [...new Set(ids)].sort();
    const models = ids.map((id) => ({ id, name: id }));
    return { models: models.length ? models : fallback };
  } catch (e) {
    return { models: fallback, warning: e.message };
  }
}

export async function testConnection(provider, model, key, baseUrl) {
  if (!key) throw httpError(400, 'Укажите API-ключ');
  const p = PROVIDERS[provider]; const base = baseOf(provider, baseUrl);
  if (p.kind === 'claude') {
    await call(provider, `${base}/v1/messages`, { method: 'POST', headers: authHeaders(provider, key), body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'Ответь одним словом: ок' }] }) }, key, 30000);
  } else {
    const tok = provider === 'openai' ? { max_completion_tokens: 16 } : { max_tokens: 16 };
    await call(provider, `${base}/chat/completions`, { method: 'POST', headers: authHeaders(provider, key), body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Ответь одним словом: ок' }], ...tok }) }, key, 30000);
  }
  return { ok: true, message: `Подключение работает: ${p.label.split(' (')[0]}, модель «${model}» отвечает` };
}

// Gemini не принимает «свободные» объекты без properties в схеме инструментов: передаём такие поля JSON-строкой и разбираем обратно.
const freeform = (s) => s && s.type === 'object' && !s.properties;
function geminiSafe(tools) {
  const jsonProps = {};
  const out = tools.map((t) => {
    const props = t.schema.properties || {};
    const np = {}; const marks = new Set();
    for (const [k, v] of Object.entries(props)) {
      if (freeform(v) || (v.type === 'array' && freeform(v.items))) {
        marks.add(k);
        np[k] = { type: 'string', description: `${v.description || ''} Передай значение как JSON-строку (${v.type === 'array' ? 'массив' : 'объект'}).`.trim() };
      } else np[k] = v;
    }
    if (marks.size) jsonProps[t.name] = marks;
    return { ...t, schema: { ...t.schema, properties: np } };
  });
  const revive = (name, input) => {
    const marks = jsonProps[name]; if (!marks) return input;
    const o = { ...input };
    for (const k of marks) if (typeof o[k] === 'string') { try { o[k] = JSON.parse(o[k]); } catch { o.__parseError = true; } }
    return o;
  };
  return { tools: out, revive };
}

// ---- Адаптеры цикла агента: единый интерфейс ----
// step(): -> { text, toolCalls:[{id,name,input}] } ; addToolResults(results) где result = {id, name, text, images:[{mime,b64}]}
export function createAdapter(provider, { key, model, system, tools, history, signal, baseUrl }) {
  const p = PROVIDERS[provider]; const base = baseOf(provider, baseUrl);
  if (p.kind === 'claude') {
    const messages = history.map((m) => ({ role: m.role, content: m.content }));
    const toolDefs = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema }));
    return {
      async step() {
        const j = await call(provider, `${base}/v1/messages`, { method: 'POST', headers: authHeaders(provider, key), body: JSON.stringify({ model, max_tokens: 8000, system, tools: toolDefs, messages }) }, key, 180000, signal);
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
  const g = p.geminiSchema ? geminiSafe(tools) : null;
  const useTools = g ? g.tools : tools;
  const messages = [{ role: 'system', content: system }, ...history.map((m) => ({ role: m.role, content: m.content }))];
  const toolDefs = useTools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }));
  return {
    async step() {
      const extra = provider === 'openai' ? {} : { max_tokens: 8000 };
      const j = await call(provider, `${base}/chat/completions`, { method: 'POST', headers: authHeaders(provider, key), body: JSON.stringify({ model, messages, tools: toolDefs, ...extra }) }, key, 180000, signal);
      const msg = j.choices?.[0]?.message || {};
      // DeepSeek Reasoner присылает reasoning_content — в историю его возвращать не нужно
      const { reasoning_content, ...clean } = msg;
      messages.push(clean);
      const toolCalls = (msg.tool_calls || []).map((c) => {
        let input = {};
        try { input = JSON.parse(c.function.arguments || '{}'); } catch { input = { __parseError: true }; }
        if (g) input = g.revive(c.function.name, input);
        return { id: c.id, name: c.function.name, input };
      });
      return { text: (msg.content || '').trim(), toolCalls };
    },
    addToolResults(results) {
      for (const r of results) messages.push({ role: 'tool', tool_call_id: r.id, content: r.text });
      const imgs = p.vision ? results.flatMap((r) => r.images || []) : [];
      if (imgs.length) {
        messages.push({ role: 'user', content: [{ type: 'text', text: 'Кадры, которые ты запросил:' }, ...imgs.map((im) => ({ type: 'image_url', image_url: { url: `data:${im.mime};base64,${im.b64}` } }))] });
      }
    },
  };
}
