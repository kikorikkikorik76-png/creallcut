// creallcut — локальный «API». Сервера нет: файлы хранятся на устройстве (IndexedDB),
// рендер и музыка работают в браузере, нейросети вызываются напрямую с телефона по вашему ключу.
// Интерфейс сохранён прежним, чтобы остальной код (чат, медиатека, инспектор) не зависел от того, где всё выполняется.
import { settings, state, setAssets, mergeAssets, setServerStatus, aiKey, aiModel, setSettings } from './store.js';
import { importFiles, listLocalAssets, deleteLocalAsset } from './local/media.js';
import { makeMusic, transcribeAsset, generateImageAsset } from './local/ai-tools.js';
import { listModels, testConnection } from './local/ai-providers.js';
import { startChat, getChat, publicChat, cancelChat } from './local/ai-agent.js';

export class ApiError extends Error {
  constructor(message, { status = 0, network = false } = {}) {
    super(message);
    this.status = status;
    this.network = network;
  }
}
const wrap = (fn) => async (...a) => {
  try { return await fn(...a); } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(e.message || String(e), { status: e.status || 0 });
  }
};

// Медиа — это blob:-адреса на устройстве, префиксов и токенов не нужно.
export const mediaUrl = (u) => u || '';
export const assetPlayUrl = (a) => (a ? a.url : '');
export const assetFullUrl = (a) => (a ? a.url : '');
export const assetThumbUrl = (a) => (a ? (a.thumbUrl || (a.kind === 'image' ? a.url : '')) : '');

const openaiKeyOf = () => settings.openaiKey || (settings.provider === 'openai' ? settings.openaiKey : '') || '';
const keyFor = (provider) => (provider === 'openai' ? settings.openaiKey : settings.claudeKey) || '';

export const api = {
  health: async () => ({ ok: true, local: true, version: 'local' }),
  assets: async () => ({ assets: await listLocalAssets() }),
  asset: async (id) => state.assets.get(id) || null,
  deleteAsset: wrap(async (id) => { await deleteLocalAsset(id); return { ok: true }; }),
  transcribe: wrap(async ({ assetId, language }) => ({ cues: await transcribeAsset(assetId, { openaiKey: openaiKeyOf(), language: language || undefined }) })),
  music: wrap(async ({ style, duration, bpm }) => makeMusic({ style, duration, bpm })),
  aiImage: wrap(async ({ prompt }) => {
    const key = openaiKeyOf();
    if (!key) throw new Error('Для генерации картинок нужен ключ OpenAI (Настройки AI)');
    return generateImageAsset(prompt, key);
  }),
  models: wrap(async (provider) => listModels(provider, keyFor(provider))),
  test: wrap(async (provider, model) => {
    try { return await testConnection(provider, model, keyFor(provider)); } catch (e) { return { ok: false, message: e.message }; }
  }),
  chatStart: wrap(async (body) => {
    const key = body.provider === 'openai' ? (body.openaiKey || body.apiKey) : body.apiKey;
    const chat = startChat(body, key, body.openaiKey || (body.provider === 'openai' ? body.apiKey : ''));
    return { chatId: chat.id };
  }),
  chatPoll: wrap(async (id, since) => {
    const c = getChat(id);
    if (!c) throw new ApiError('Чат не найден', { status: 404 });
    return publicChat(c, since | 0);
  }),
  chatCancel: wrap(async (id) => ({ ok: cancelChat(id) })),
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
  if (!id) throw new ApiError('Не удалось получить список моделей. Укажите модель вручную в настройках.');
  setSettings(settings.provider === 'openai' ? { openaiModel: id } : { claudeModel: id });
  return id;
}

// Сервер не нужен — всегда «готово»
export async function checkServer() {
  setServerStatus('ok', { ok: true, local: true });
  return 'ok';
}

export async function loadAssets() {
  const list = await listLocalAssets();
  setAssets(list);
  return list;
}

// Импорт файлов с прогрессом. Возвращает промис с .abort()
export function uploadAssets(files, onProgress) {
  let aborted = false;
  const p = (async () => {
    const out = []; let done = 0; const errors = [];
    const total = files.reduce((s, f) => s + f.size, 0) || 1; let loaded = 0;
    for (const f of files) {
      if (aborted) throw new ApiError('Загрузка отменена.');
      try {
        const r = await importFiles([f]);
        out.push(...r.assets); mergeAssets(r.assets);
      } catch (e) { errors.push(e.message); }
      done += 1; loaded += f.size;
      onProgress?.(done / files.length, loaded, total);
    }
    if (!out.length && errors.length) throw new ApiError(errors.join('; '));
    return out;
  })();
  p.abort = () => { aborted = true; };
  return p;
}

export const watchProxies = () => {};
