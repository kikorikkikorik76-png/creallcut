import { createAdapter, PROVIDERS } from './ai-providers.js';
import { TOOLS, execTool, summarizeProject, touch } from './ai-tools.js';
import { state, getAsset } from '../store.js';
import { normalizeProject, TRANSITIONS, EFFECTS, ANIMS, BG_THEMES, FONTS, uid } from '../schema.js';
const httpError = (status, message) => Object.assign(new Error(message), { status });
const scrub = (text, secrets = []) => {
  let out = String(text ?? '');
  for (const s of secrets) if (s && s.length > 8) out = out.split(s).join('***');
  return out.replace(/(sk-[A-Za-z0-9_-]{10,}|sk-ant-[A-Za-z0-9_-]{10,})/g, '***');
};
const listAssets = () => [...state.assets.values()];

const MAX_STEPS = 30;
const chats = new Map();

export const getChat = (id) => chats.get(id);
export function cancelChat(id) { const c = chats.get(id); if (!c) return false; c.controller.abort(); if (c.status === 'running') { c.status = 'error'; c.error = 'Отменено'; } return true; }
setInterval(() => { const lim = Date.now() - 3600e3; for (const [id, c] of chats) if (c.createdAt < lim) chats.delete(id); }, 600e3);

const SYSTEM = (project, assets, mentioned) => `Ты — AI-монтажёр в видеоредакторе creallcut. Пользователь монтирует видео ТОЛЬКО через общение с тобой: ты сам вносишь все правки в проект с помощью инструментов. Отвечай по-русски, кратко и по делу.

ПРАВИЛА РАБОТЫ
1. Всегда работай точечно с ТЕКУЩИМ проектом: если просят «сделай текст крупнее», «замени фон третьего уровня», «убери музыку», «поменяй местами 1 и 2», «ускорь переходы» — меняй только нужное (update_scene/update_layer/set_audio/swap_scenes/set_transition…), а НЕ пересоздавай проект.
2. Для нового монтажа составь план и собери сцены. Сопоставляй файлы с описанием по именам файлов и по @[упоминаниям] в сообщении. Если непонятно какой файл к чему относится или не хватает названий/авторов — не выдумывай: задай ОДИН короткий уточняющий вопрос (ответом без вызова инструментов) и перечисли, что именно нужно.
3. Если нужно понять содержимое видео — вызови view_asset_frames; для выбора лучших моментов — find_highlights, затем обрежь слой параметрами in и duration.
4. Делай красиво: тематический фон (bg.theme), крупные читаемые тексты с анимацией появления (anim.in), переходы (transition) между сценами, при необходимости эффекты и музыка (generate_music). Для топа/рейтинга порядок сцен — от последнего места к первому, номер места покажи крупным текстом.
5. После правок кратко (1–4 предложения) сообщи, что именно сделано. Не вставляй JSON в ответ.
6. Если ключ OpenAI не задан, не вызывай generate_image/transcribe_asset — предложи пользователю добавить ключ в настройках.

ФОРМАТ ПРОЕКТА (координаты — доли кадра 0..1, x,y — левый верхний угол бокса слоя, w,h — размер)
- Сцена: { name, duration (сек), bg, layers[], transition:{type,duration}, effects[] }. transition — переход ИЗ этой сцены в следующую.
- bg: { type:'gradient'|'color'|'asset', theme:${Object.keys(BG_THEMES).join('|')}, color, color2, color3, animated, assetId, blur, dim(0..0.9), kenburns }
- Слой video: { type:'video', assetId, x,y,w,h, start (сек от начала сцены), duration|null, in (с какой секунды файла), speed, volume, fit:'contain'|'cover'|'stretch', opacity, anim }
- Слой image: { type:'image', assetId, x,y,w,h, start, duration, fit, kenburns, opacity, anim }
- Слой text: { type:'text', text, x,y,w,h, fontSize (доля высоты кадра, обычно 0.05–0.12), color, font:${FONTS.join('|')}, bold, align:'left|center|right', valign:'top|middle|bottom', stroke, strokeColor, shadow, bg (цвет плашки), bgOpacity, start, duration, anim }
- Слой shape: { type:'shape', x,y,w,h, color, opacity, start, duration }
- anim: { in, out: ${ANIMS.join('|')}, duration }
- Переходы: ${TRANSITIONS.join(', ')}. Эффекты: ${EFFECTS.join(', ')}.
- Пример макета «название сверху, автор снизу, видео по центру»: текст название {x:0.05,y:0.03,w:0.9,h:0.12}, видео {x:0.05,y:0.18,w:0.9,h:0.64,fit:'contain'}, текст автор {x:0.05,y:0.85,w:0.9,h:0.1}. Номер места — отдельный крупный текст или плашка (shape).

ТЕКУЩИЙ ПРОЕКТ:
${JSON.stringify(summarizeProject(project))}

ЗАГРУЖЕННЫЕ ФАЙЛЫ (id — имя — тип — длительность):
${assets.map((a) => `- ${a.id} — «${a.name}» — ${a.kind}${a.kind !== 'image' ? ` ${a.duration.toFixed(1)}с` : ''}${a.width ? ` ${a.width}x${a.height}` : ''}${a.hasAudio ? ' со звуком' : ''}`).join('\n') || '(пусто)'}
${mentioned.length ? `\nПользователь упомянул в сообщении: ${mentioned.map((a) => `«${a.name}» (${a.id})`).join(', ')}` : ''}`;

const NO_VISION = `

ВАЖНО: эта модель не видит изображения, инструмента view_asset_frames у тебя нет. Определяй содержимое файлов по их именам, длительности и сообщению пользователя (find_highlights по-прежнему доступен). Если без картинки не понять, какой файл к чему относится, задай уточняющий вопрос.`;

const toolText = (name, i) => {
  const q = (s) => (s ? `«${String(s).slice(0, 40)}»` : '');
  switch (name) {
    case 'view_asset_frames': return 'Смотрю кадры видео…';
    case 'find_highlights': return 'Ищу лучшие моменты…';
    case 'add_scene': return `Создаю сцену ${q(i.scene?.name)}…`;
    case 'update_scene': return `Меняю сцену ${i.scene}…`;
    case 'remove_scene': return `Удаляю сцену ${i.scene}…`;
    case 'move_scene': case 'swap_scenes': return 'Меняю порядок сцен…';
    case 'duplicate_scene': return 'Дублирую сцену…';
    case 'add_layer': return 'Добавляю слой…';
    case 'update_layer': return 'Правлю слой…';
    case 'remove_layer': return 'Убираю слой…';
    case 'set_transition': return 'Настраиваю переходы…';
    case 'apply_effect': return `Эффект «${i.effect}»…`;
    case 'set_audio': case 'remove_audio': return 'Настраиваю музыку…';
    case 'generate_music': return 'Сочиняю музыку…';
    case 'transcribe_asset': return 'Распознаю речь…';
    case 'set_subtitles': return 'Субтитры…';
    case 'generate_image': return 'Рисую изображение…';
    case 'set_project_settings': return 'Настройки проекта…';
    default: return 'Изучаю проект…';
  }
};

export function startChat(body, key, openaiKey) {
  const { provider, model } = body;
  const P = PROVIDERS[provider];
  if (!P) throw httpError(400, 'Неизвестный провайдер нейросети');
  if (!model) throw httpError(400, 'Выберите модель в настройках AI');
  if (!key) throw httpError(400, `Добавьте API-ключ (${P.label.split(' (')[0]}) в настройках AI`);
  if (provider === 'custom' && !body.baseUrl) throw httpError(400, 'Укажите адрес API в настройках AI');
  const history = (Array.isArray(body.messages) ? body.messages : []).filter((m) => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim()).slice(-30);
  if (!history.length || history[history.length - 1].role !== 'user') throw httpError(400, 'Нет сообщения пользователя');
  // у Claude первая реплика должна быть от user
  while (history.length && history[0].role !== 'user') history.shift();

  const project = normalizeProject(body.project || {});
  const mentioned = (Array.isArray(body.mentions) ? body.mentions : []).map(getAsset).filter(Boolean);
  const chat = { id: uid('chat'), status: 'running', events: [], reply: null, project: null, error: null, createdAt: Date.now(), controller: new AbortController() };
  chats.set(chat.id, chat);
  const push = (type, text) => chat.events.push({ i: chat.events.length, type, text });
  const ctx = { project, openaiKey, newAssets: [] };

  (async () => {
    const adapter = createAdapter(provider, { key, model, baseUrl: body.baseUrl, system: SYSTEM(project, listAssets(), mentioned) + (P.vision ? '' : NO_VISION), tools: P.vision ? TOOLS : TOOLS.filter((t) => t.name !== 'view_asset_frames'), history, signal: chat.controller.signal });
    let finalText = '';
    for (let step = 0; step < MAX_STEPS; step++) {
      if (chat.controller.signal.aborted) throw new Error('Отменено');
      const r = await adapter.step();
      if (r.text) finalText = r.text;
      if (!r.toolCalls.length) break;
      const results = [];
      for (const c of r.toolCalls) {
        push('tool', toolText(c.name, c.input));
        try {
          if (c.input.__parseError) throw new Error('Некорректные аргументы инструмента, повтори вызов с валидным JSON');
          const out = await execTool(c.name, c.input, ctx);
          ctx.project = normalizeProject(ctx.project); touch(ctx);
          results.push({ id: c.id, name: c.name, ...(typeof out === 'string' ? { text: out } : out) });
        } catch (e) {
          results.push({ id: c.id, name: c.name, text: `ОШИБКА: ${e.message}. Исправь вызов и попробуй снова.` });
        }
      }
      adapter.addToolResults(results);
      if (step === MAX_STEPS - 1) finalText = finalText || 'Остановился: слишком много шагов. Проверьте результат и напишите, что доделать.';
    }
    chat.project = normalizeProject(ctx.project);
    chat.reply = finalText || 'Готово.';
    chat.status = 'done';
  })().catch((e) => {
    if (chat.status === 'error') return;
    chat.status = 'error';
    chat.error = scrub(e.message, [key, openaiKey]);
  });
  return chat;
}

export function publicChat(c, since = 0) {
  return { status: c.status, events: c.events.filter((e) => e.i >= since), reply: c.reply, project: c.status === 'done' ? c.project : null, error: c.error };
}
