// creallcut — клиент REST API (контракт: docs/ARCHITECTURE.md).
import { settings, state, setAssets, mergeAssets, setServerStatus, aiKey, aiModel, setSettings } from './store.js';

export class ApiError extends Error {
  constructor(message, { status = 0, network = false } = {}) {
    super(message);
    this.status = status;
    this.network = network;
  }
}

export function serverBase() {
  let u = (settings.serverUrl || '').trim().replace(/\/+$/, '');
  if (u && !/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = `http://${u}`;
  return u;
}
const authHeaders = () => (settings.token ? { 'X-Access-Token': settings.token } : {});

// Абсолютный URL медиа с ?token=
export function mediaUrl(u, { download = false, token = true } = {}) {
  if (!u) return '';
  if (/^(data:|blob:)/i.test(u)) return u;
  let full = /^https?:\/\//i.test(u) ? u : serverBase() + (u.startsWith('/') ? '' : '/') + u;
  const q = [];
  if (download) q.push('download=1');
  if (token && settings.token) q.push(`token=${encodeURIComponent(settings.token)}`);
  if (q.length) full += (full.includes('?') ? '&' : '?') + q.join('&');
  return full;
}
export const assetPlayUrl = (a) => (a ? mediaUrl(a.kind === 'video' ? (a.proxyUrl || a.url) : a.url) : '');
export const assetFullUrl = (a) => (a ? mediaUrl(a.url) : '');
export const assetThumbUrl = (a) => (a ? (a.thumbUrl ? mediaUrl(a.thumbUrl) : (a.kind === 'image' ? mediaUrl(a.proxyUrl || a.url) : '')) : '');

function httpMessage(status, data) {
  if (data && typeof data.error === 'string' && data.error) return data.error;
  if (status === 401 || status === 403) return 'Неверный или отсутствующий токен доступа. Проверьте токен в настройках.';
  if (status === 404) return 'Сервер не нашёл этот метод API. Проверьте адрес сервера в настройках.';
  if (status === 413) return 'Файл слишком большой для сервера.';
  if (status === 429) return 'Слишком много запросов. Подождите немного.';
  if (status >= 500) return `Ошибка на сервере (${status}). Попробуйте ещё раз.`;
  return `Ошибка запроса (${status}).`;
}
const NET_MSG = 'Сервер недоступен. Проверьте адрес сервера, подключение к сети и что бэкенд запущен.';

async function req(method, path, body, { timeout = 30000, signal } = {}) {
  const ctrl = new AbortController();
  const timer = timeout ? setTimeout(() => ctrl.abort(new Error('timeout')), timeout) : 0;
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });
  let res;
  try {
    res = await fetch(serverBase() + path, {
      method,
      headers: { ...authHeaders(), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } catch (e) {
    if (signal?.aborted) throw new ApiError('Запрос отменён.', { network: false });
    if (String(e?.message).includes('timeout') || e?.name === 'AbortError') throw new ApiError('Сервер долго не отвечает. Попробуйте ещё раз.', { network: true });
    throw new ApiError(NET_MSG, { network: true });
  } finally { clearTimeout(timer); }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* не JSON */ }
  if (!res.ok) throw new ApiError(httpMessage(res.status, data), { status: res.status });
  if (data === null || typeof data !== 'object') throw new ApiError('Ответ не похож на API creallcut. Проверьте адрес сервера в настройках.', { status: res.status });
  return data;
}

export const api = {
  health: () => req('GET', '/api/health', undefined, { timeout: 8000 }),
  assets: () => req('GET', '/api/assets'),
  asset: (id) => req('GET', `/api/assets/${encodeURIComponent(id)}`),
  deleteAsset: (id) => req('DELETE', `/api/assets/${encodeURIComponent(id)}`),
  render: (project, quality) => req('POST', '/api/render', { project, quality }, { timeout: 60000 }),
  job: (id) => req('GET', `/api/jobs/${encodeURIComponent(id)}`),
  cancelJob: (id) => req('POST', `/api/jobs/${encodeURIComponent(id)}/cancel`, {}),
  transcribe: ({ assetId, language }) => req('POST', '/api/transcribe', { assetId, openaiKey: settings.openaiKey || undefined, language: language || undefined }, { timeout: 600000 }),
  music: ({ style, duration, bpm }) => req('POST', '/api/music', { style, duration, bpm: bpm || undefined }, { timeout: 120000 }),
  aiImage: ({ prompt }) => req('POST', '/api/ai/image', { prompt, openaiKey: settings.openaiKey || undefined, apiKey: settings.claudeKey || undefined }, { timeout: 180000 }),
  models: (provider) => req('POST', '/api/ai/models', { provider, apiKey: (provider === 'openai' ? settings.openaiKey : settings.claudeKey) || undefined }, { timeout: 30000 }),
  test: (provider, model) => req('POST', '/api/ai/test', { provider, model, apiKey: (provider === 'openai' ? settings.openaiKey : settings.claudeKey) || undefined }, { timeout: 60000 }),
  chatStart: (body) => req('POST', '/api/ai/chat', body, { timeout: 60000 }),
  chatPoll: (id, since) => req('GET', `/api/ai/chat/${encodeURIComponent(id)}?since=${since | 0}`, undefined, { timeout: 15000 }),
  chatCancel: (id) => req('POST', `/api/ai/chat/${encodeURIComponent(id)}/cancel`, {}),
};

// Тело запроса чата по текущим настройкам
export function chatBody({ project, messages, mentions }) {
  return {
    provider: settings.provider, model: aiModel(),
    apiKey: aiKey() || undefined, openaiKey: settings.openaiKey || undefined,
    project, messages, mentions,
  };
}

// Выбрать модель, если не задана
export async function ensureModel() {
  if (aiModel()) return aiModel();
  const r = await api.models(settings.provider);
  const id = r.models?.[0]?.id;
  if (!id) throw new ApiError('Сервер не вернул список моделей. Укажите модель вручную в настройках.');
  setSettings(settings.provider === 'openai' ? { openaiModel: id } : { claudeModel: id });
  return id;
}

// ---------- сервер ----------
export async function checkServer() {
  try {
    const h = await api.health();
    if (h.authRequired) {
      try { await api.assets(); } catch (e) {
        if (e.status === 401 || e.status === 403) { setServerStatus('auth', h, e.message); return 'auth'; }
        throw e;
      }
    }
    setServerStatus('ok', h);
    return 'ok';
  } catch (e) {
    setServerStatus('down', null, e.message);
    return 'down';
  }
}

export async function loadAssets() {
  const r = await api.assets();
  setAssets(r.assets || []);
  watchProxies();
  return r.assets || [];
}

// Загрузка с прогрессом (XHR). Возвращает промис с .abort()
export function uploadAssets(files, onProgress) {
  const xhr = new XMLHttpRequest();
  const p = new Promise((resolve, reject) => {
    const fd = new FormData();
    for (const f of files) fd.append('files', f, f.name);
    xhr.open('POST', `${serverBase()}/api/assets`);
    if (settings.token) xhr.setRequestHeader('X-Access-Token', settings.token);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total, e.loaded, e.total); };
    xhr.onerror = () => reject(new ApiError(NET_MSG, { network: true }));
    xhr.onabort = () => reject(new ApiError('Загрузка отменена.'));
    xhr.ontimeout = () => reject(new ApiError('Загрузка заняла слишком много времени.', { network: true }));
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300 && data && Array.isArray(data.assets)) {
        mergeAssets(data.assets);
        watchProxies();
        resolve(data.assets);
      } else reject(new ApiError(httpMessage(xhr.status, data), { status: xhr.status }));
    };
    xhr.send(fd);
  });
  p.abort = () => xhr.abort();
  return p;
}

// Опрос assets с proxyStatus=pending раз в 3 с
let proxyTimer = 0;
export function watchProxies() {
  if (proxyTimer) return;
  const tick = async () => {
    const pending = [...state.assets.values()].filter((a) => a.proxyStatus === 'pending');
    if (!pending.length) { proxyTimer = 0; return; }
    for (const a of pending) {
      try { mergeAssets([await api.asset(a.id)]); } catch (e) { if (e.network) break; }
    }
    proxyTimer = setTimeout(tick, 3000);
  };
  proxyTimer = setTimeout(tick, 3000);
}
