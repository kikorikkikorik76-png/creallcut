// Инструменты AI-монтажёра. Каждый меняет рабочую копию проекта (ctx.project) и возвращает текст для модели.
import fs from 'node:fs';
import path from 'node:path';
import { config, dirs } from '../config.js';
import { run, httpError } from '../utils.js';
import { loadAsset, assetFile, listAssets, publicAsset, registerFile, newUploadName } from '../assets.js';
import { generateMusicAsset, MUSIC_STYLES } from '../music.js';
import { transcribeAsset } from '../transcribe.js';
import {
  normalizeProject, normalizeScene, normalizeLayer, normalizeAudio, uid, totalDuration, sceneStarts,
  TRANSITIONS, EFFECTS, ANIMS, ASPECTS, BG_THEMES,
} from '../../../frontend/js/schema.js';

const obj = (properties, required = []) => ({ type: 'object', properties, required });
const S = { type: 'string' }, N = { type: 'number' };
const ref = { description: 'Номер (с 1) или id', anyOf: [{ type: 'integer' }, { type: 'string' }] };
const anyObj = (d) => ({ type: 'object', description: d, additionalProperties: true });

export const TOOLS = [
  { name: 'get_project', description: 'Текущее состояние проекта: сцены, слои, аудио, субтитры и общая длительность.', schema: obj({}) },
  { name: 'list_assets', description: 'Все загруженные файлы (id, имя, тип, длительность, размер кадра, есть ли звук).', schema: obj({}) },
  { name: 'view_asset_frames', description: 'Посмотреть кадры видео/изображения, чтобы понять содержимое. До 6 кадров.', schema: obj({ assetId: S, count: { type: 'integer', description: '1-6, по умолчанию 4' }, times: { type: 'array', items: N, description: 'Секунды; если не заданы, кадры равномерно по ролику' } }, ['assetId']) },
  { name: 'find_highlights', description: 'Найти самые яркие фрагменты видео (по громкости и смене кадров). Возвращает таймкоды для обрезки.', schema: obj({ assetId: S, clipSeconds: N, count: { type: 'integer' } }, ['assetId']) },
  { name: 'set_project_settings', description: 'Название, формат кадра (aspect: 16:9, 9:16, 1:1, 4:5), fps, эффекты всего проекта.', schema: obj({ name: S, aspect: S, fps: N, effects: { type: 'array', items: S } }) },
  { name: 'add_scene', description: 'Добавить сцену. scene — объект по схеме проекта (name, duration, bg, transition, effects, layers[]). index — позиция (с 1), по умолчанию в конец.', schema: obj({ scene: anyObj('Сцена по схеме проекта'), index: { type: 'integer' } }, ['scene']) },
  { name: 'update_scene', description: 'Изменить поля сцены (patch: name, duration, bg, transition, effects). Слои не трогает — для них add_layer/update_layer.', schema: obj({ scene: ref, patch: anyObj('Поля для изменения') }, ['scene', 'patch']) },
  { name: 'remove_scene', description: 'Удалить сцену.', schema: obj({ scene: ref }, ['scene']) },
  { name: 'move_scene', description: 'Переместить сцену на другую позицию (позиции с 1).', schema: obj({ from: { type: 'integer' }, to: { type: 'integer' } }, ['from', 'to']) },
  { name: 'swap_scenes', description: 'Поменять две сцены местами.', schema: obj({ a: { type: 'integer' }, b: { type: 'integer' } }, ['a', 'b']) },
  { name: 'duplicate_scene', description: 'Дублировать сцену.', schema: obj({ scene: ref }, ['scene']) },
  { name: 'add_layer', description: 'Добавить слой в сцену (video/image/text/shape). Возвращает id слоя.', schema: obj({ scene: ref, layer: anyObj('Слой по схеме') }, ['scene', 'layer']) },
  { name: 'update_layer', description: 'Изменить слой (patch). Для текста: text, fontSize, color, font, anim, x, y, w, h и т.д.', schema: obj({ scene: ref, layer: ref, patch: anyObj('Поля для изменения') }, ['scene', 'layer', 'patch']) },
  { name: 'remove_layer', description: 'Удалить слой.', schema: obj({ scene: ref, layer: ref }, ['scene', 'layer']) },
  { name: 'set_transition', description: 'Переход после сцены (scene) или после ВСЕХ сцен (scene="all").', schema: obj({ scene: ref, type: { type: 'string', enum: TRANSITIONS }, duration: N }, ['scene', 'type']) },
  { name: 'apply_effect', description: 'Включить/выключить эффект на сцене или на всём проекте (scene="project").', schema: obj({ scene: ref, effect: { type: 'string', enum: EFFECTS }, enabled: { type: 'boolean' } }, ['scene', 'effect', 'enabled']) },
  { name: 'set_audio', description: 'Добавить или обновить аудиодорожку (музыка/звук). id — чтобы изменить существующую. volume 0..1, start/in/duration сек, fadeIn/fadeOut, loop.', schema: obj({ audio: anyObj('assetId, volume, start, in, duration, fadeIn, fadeOut, loop'), id: S }, ['audio']) },
  { name: 'remove_audio', description: 'Удалить аудиодорожку по id или all=true для всех.', schema: obj({ id: S, all: { type: 'boolean' } }) },
  { name: 'generate_music', description: `Сгенерировать фоновую музыку. Стили: ${MUSIC_STYLES.join(', ')}. addToProject=true сразу добавит дорожку на весь ролик.`, schema: obj({ style: { type: 'string', enum: MUSIC_STYLES }, duration: N, volume: N, addToProject: { type: 'boolean' } }, ['style']) },
  { name: 'transcribe_asset', description: 'Распознать речь (Whisper). addToSubtitles=true добавит субтитры в проект (если ассет используется в проекте — со сдвигом по таймлайну).', schema: obj({ assetId: S, addToSubtitles: { type: 'boolean' }, language: S }, ['assetId']) },
  { name: 'set_subtitles', description: 'Задать субтитры вручную: cues [{start,end,text}] в секундах проекта; style {fontSize,color,y,box}.', schema: obj({ cues: { type: 'array', items: anyObj('cue') }, style: anyObj('style') }) },
  { name: 'generate_image', description: 'Сгенерировать изображение (OpenAI Images) — например, фон. Возвращает новый assetId.', schema: obj({ prompt: S, size: { type: 'string', enum: ['1024x1024', '1536x1024', '1024x1536'] } }, ['prompt']) },
];

const findScene = (p, r) => {
  if (r == null) throw new Error('Не указана сцена');
  let i = -1;
  if (typeof r === 'number' || /^\d+$/.test(String(r))) i = Number(r) - 1; else i = p.scenes.findIndex((s) => s.id === r);
  if (i < 0 || i >= p.scenes.length) throw new Error(`Сцены «${r}» нет. Сейчас сцен: ${p.scenes.length}`);
  return i;
};
const findLayer = (sc, r) => {
  let i = -1;
  if (typeof r === 'number' || /^\d+$/.test(String(r))) i = Number(r) - 1; else i = sc.layers.findIndex((l) => l.id === r);
  if (i < 0 || i >= sc.layers.length) throw new Error(`Слоя «${r}» нет в сцене «${sc.name}». Слоёв: ${sc.layers.length}`);
  return i;
};
const checkAssets = (ids) => { for (const id of ids.filter(Boolean)) if (!loadAsset(id)) throw new Error(`Файла с id «${id}» нет. Посмотри list_assets`); };
const assetIdsIn = (o) => [o.assetId, ...(o.bg?.assetId ? [o.bg.assetId] : []), ...(o.layers || []).map((l) => l.assetId)];
const touch = (ctx) => {
  const p = ctx.project;
  const ids = new Set(p.assetIds);
  for (const s of p.scenes) { if (s.bg.assetId) ids.add(s.bg.assetId); for (const l of s.layers) if (l.assetId) ids.add(l.assetId); }
  for (const a of p.audio) if (a.assetId) ids.add(a.assetId);
  p.assetIds = [...ids];
  p.updatedAt = Date.now();
};
const sceneBrief = (s, i, p) => `${i + 1}. «${s.name}» [${s.id}] ${s.duration}с, слоёв ${s.layers.length}`;
const hasAsset = (ctx, id) => ctx.project.assetIds.includes(id);

export function summarizeProject(p) {
  const starts = sceneStarts(p);
  return {
    name: p.name, size: `${p.width}x${p.height}`, fps: p.fps, totalSeconds: +totalDuration(p).toFixed(2), effects: p.effects,
    scenes: p.scenes.map((s, i) => ({
      n: i + 1, id: s.id, name: s.name, startsAt: +starts[i].toFixed(2), duration: s.duration, bg: s.bg.type === 'asset' ? { type: 'asset', assetId: s.bg.assetId } : { type: s.bg.type, theme: s.bg.theme }, transition: s.transition, effects: s.effects,
      layers: s.layers.map((l, j) => ({ n: j + 1, id: l.id, type: l.type, name: l.name, ...(l.assetId ? { assetId: l.assetId } : {}), ...(l.text != null ? { text: l.text } : {}), x: l.x, y: l.y, w: l.w, h: l.h, start: l.start, duration: l.duration, ...(l.type === 'video' ? { in: l.in, speed: l.speed, volume: l.volume } : {}), anim: l.anim })),
    })),
    audio: p.audio, subtitleCues: p.subtitles.cues.length,
  };
}

async function extractFrames(m, times, w = 512) {
  const out = [];
  for (const t of times) {
    const f = path.join(dirs.tmp, `f_${Math.random().toString(36).slice(2)}.jpg`);
    const r = await run(config.ffmpeg, ['-y', '-v', 'error', '-ss', String(Math.max(0, t)), '-i', assetFile(m), '-frames:v', '1', '-vf', `scale=${w}:-2`, '-q:v', '5', f]);
    if (r.code === 0 && fs.existsSync(f)) { out.push({ mime: 'image/jpeg', b64: fs.readFileSync(f).toString('base64'), t }); fs.rmSync(f, { force: true }); }
  }
  return out;
}

export async function findHighlights(m, clip = 8, count = 3) {
  const dur = m.duration || 0;
  if (!dur) return [];
  const scoreBy = new Map();
  const bump = (sec, v) => scoreBy.set(sec, (scoreBy.get(sec) || 0) + v);
  if (m.kind === 'video') {
    const r = await run(config.ffmpeg, ['-v', 'error', '-i', assetFile(m), '-vf', "fps=4,scale=160:-2,select='gt(scene,0.25)',metadata=print:file=-", '-an', '-f', 'null', '-']);
    for (const mm of (r.stdout + r.stderr).matchAll(/pts_time:([\d.]+)/g)) bump(Math.floor(+mm[1]), 1.5);
  }
  if (m.hasAudio) {
    const r = await run(config.ffmpeg, ['-v', 'error', '-i', assetFile(m), '-vn', '-af', 'aresample=8000,asetnsamples=n=8000:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-', '-f', 'null', '-']);
    let t = null;
    for (const line of r.stdout.split('\n')) {
      const a = line.match(/pts_time:([\d.]+)/); if (a) t = Math.floor(+a[1]);
      const b = line.match(/RMS_level=(-?[\d.]+|-inf)/);
      if (b && t != null) { const db = b[1] === '-inf' ? -90 : +b[1]; bump(t, Math.max(0, (db + 60) / 20)); }
    }
  }
  const windows = [];
  for (let s = 0; s + 1 <= dur; s += 1) {
    let sum = 0; for (let k = 0; k < clip; k++) sum += scoreBy.get(Math.floor(s + k)) || 0;
    windows.push({ start: s, score: sum });
  }
  windows.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const w of windows) {
    if (picked.length >= count) break;
    if (picked.every((p) => Math.abs(p.start - w.start) >= clip)) picked.push(w);
  }
  if (!picked.length) picked.push({ start: 0, score: 0 });
  return picked.map((p) => ({ start: p.start, end: Math.min(dur, p.start + clip), score: +p.score.toFixed(1) }));
}

export async function execTool(name, input, ctx) {
  const p = ctx.project;
  switch (name) {
    case 'get_project': return JSON.stringify(summarizeProject(p));
    case 'list_assets': return JSON.stringify(listAssets().map((a) => ({ id: a.id, name: a.name, kind: a.kind, duration: +a.duration.toFixed(1), size: a.width ? `${a.width}x${a.height}` : null, hasAudio: a.hasAudio })));
    case 'view_asset_frames': {
      const m = loadAsset(input.assetId); if (!m) throw new Error('Файл не найден');
      if (m.kind === 'audio') throw new Error('У аудиофайла нет кадров');
      const n = Math.max(1, Math.min(6, input.count || 4));
      const times = Array.isArray(input.times) && input.times.length ? input.times.slice(0, 6) : m.kind === 'image' ? [0] : Array.from({ length: n }, (_, i) => (m.duration * (i + 0.5)) / n);
      const images = await extractFrames(m, times);
      return { text: `Кадры «${m.name}» на секундах: ${images.map((i) => i.t.toFixed(1)).join(', ')} (длительность ${m.duration.toFixed(1)} с, ${m.width}x${m.height})`, images };
    }
    case 'find_highlights': {
      const m = loadAsset(input.assetId); if (!m) throw new Error('Файл не найден');
      const r = await findHighlights(m, input.clipSeconds || 8, input.count || 3);
      return `Лучшие фрагменты «${m.name}» (start/end в секундах файла): ${JSON.stringify(r)}`;
    }
    case 'set_project_settings': {
      if (input.name) p.name = String(input.name);
      if (input.aspect) { const a = ASPECTS[input.aspect]; if (!a) throw new Error(`Формат: ${Object.keys(ASPECTS).join(', ')}`); p.width = a.width; p.height = a.height; }
      if (input.fps) p.fps = input.fps;
      if (Array.isArray(input.effects)) p.effects = input.effects;
      return 'Настройки проекта обновлены';
    }
    case 'add_scene': {
      checkAssets(assetIdsIn(input.scene));
      const sc = normalizeScene(input.scene);
      const idx = input.index ? Math.max(0, Math.min(p.scenes.length, input.index - 1)) : p.scenes.length;
      p.scenes.splice(idx, 0, sc);
      return `Сцена добавлена: ${sceneBrief(sc, idx, p)}; id слоёв: ${sc.layers.map((l) => `${l.id}(${l.type})`).join(', ') || '—'}`;
    }
    case 'update_scene': {
      const i = findScene(p, input.scene); const cur = p.scenes[i];
      checkAssets([input.patch.bg?.assetId]);
      const { layers, id, ...patch } = input.patch;
      p.scenes[i] = normalizeScene({ ...cur, ...patch, bg: patch.bg ? { ...cur.bg, ...patch.bg } : cur.bg, transition: patch.transition ? { ...cur.transition, ...patch.transition } : cur.transition, layers: cur.layers, id: cur.id });
      return `Сцена ${i + 1} обновлена`;
    }
    case 'remove_scene': { const i = findScene(p, input.scene); const [s] = p.scenes.splice(i, 1); return `Сцена «${s.name}» удалена`; }
    case 'move_scene': {
      const a = findScene(p, input.from); const b = Math.max(0, Math.min(p.scenes.length - 1, input.to - 1));
      const [s] = p.scenes.splice(a, 1); p.scenes.splice(b, 0, s); return `Сцена «${s.name}» теперь ${b + 1}-я`;
    }
    case 'swap_scenes': {
      const a = findScene(p, input.a), b = findScene(p, input.b); [p.scenes[a], p.scenes[b]] = [p.scenes[b], p.scenes[a]]; return `Сцены ${a + 1} и ${b + 1} поменялись местами`;
    }
    case 'duplicate_scene': {
      const i = findScene(p, input.scene); const c = JSON.parse(JSON.stringify(p.scenes[i])); c.id = uid('sc'); c.layers.forEach((l) => { l.id = uid('lay'); });
      p.scenes.splice(i + 1, 0, normalizeScene(c)); return `Сцена продублирована (теперь ${i + 2}-я)`;
    }
    case 'add_layer': {
      const i = findScene(p, input.scene); checkAssets([input.layer.assetId]);
      const l = normalizeLayer(input.layer); p.scenes[i].layers.push(l); return `Слой добавлен, id=${l.id}`;
    }
    case 'update_layer': {
      const i = findScene(p, input.scene); const sc = p.scenes[i]; const j = findLayer(sc, input.layer);
      checkAssets([input.patch.assetId]);
      const { id, type, ...patch } = input.patch; const cur = sc.layers[j];
      sc.layers[j] = normalizeLayer({ ...cur, ...patch, anim: patch.anim ? { ...cur.anim, ...patch.anim } : cur.anim, id: cur.id, type: cur.type });
      return `Слой ${j + 1} в сцене ${i + 1} обновлён`;
    }
    case 'remove_layer': { const i = findScene(p, input.scene); const j = findLayer(p.scenes[i], input.layer); p.scenes[i].layers.splice(j, 1); return 'Слой удалён'; }
    case 'set_transition': {
      const apply = (s) => { s.transition = { type: input.type, duration: input.duration ?? s.transition.duration }; };
      if (input.scene === 'all') p.scenes.forEach(apply); else apply(p.scenes[findScene(p, input.scene)]);
      return 'Переход обновлён';
    }
    case 'apply_effect': {
      const target = input.scene === 'project' ? p : p.scenes[findScene(p, input.scene)];
      const set = new Set(target.effects); if (input.enabled) set.add(input.effect); else set.delete(input.effect);
      target.effects = [...set]; return `Эффект «${input.effect}» ${input.enabled ? 'включён' : 'выключен'}`;
    }
    case 'set_audio': {
      checkAssets([input.audio.assetId]);
      const idx = input.id ? p.audio.findIndex((a) => a.id === input.id) : -1;
      if (idx >= 0) { p.audio[idx] = normalizeAudio({ ...p.audio[idx], ...input.audio, id: p.audio[idx].id }); return 'Дорожка обновлена'; }
      const a = normalizeAudio(input.audio); p.audio.push(a); return `Аудиодорожка добавлена, id=${a.id}`;
    }
    case 'remove_audio': {
      if (input.all) p.audio = []; else p.audio = p.audio.filter((a) => a.id !== input.id);
      return 'Музыка/звук удалены';
    }
    case 'generate_music': {
      const total = totalDuration(p) || 30;
      const m = await generateMusicAsset({ style: input.style, duration: input.duration || Math.ceil(total) + 2 });
      ctx.newAssets.push(m.id);
      if (input.addToProject !== false) p.audio.push(normalizeAudio({ assetId: m.id, name: m.name, volume: input.volume ?? 0.5, start: 0, loop: true }));
      return `Музыка создана: assetId=${m.id}${input.addToProject !== false ? ', добавлена на дорожку' : ''}`;
    }
    case 'transcribe_asset': {
      const cues = await transcribeAsset(input.assetId, { openaiKey: ctx.openaiKey, language: input.language });
      if (input.addToSubtitles) {
        const starts = sceneStarts(p); const out = [];
        for (const [si, s] of p.scenes.entries()) for (const l of s.layers) if (l.type === 'video' && l.assetId === input.assetId) {
          const ld = Math.min(l.duration ?? s.duration, s.duration - l.start);
          for (const c of cues) {
            const a = (c.start - l.in) / l.speed, b = (c.end - l.in) / l.speed;
            if (b <= 0 || a >= ld) continue;
            out.push({ start: +(starts[si] + l.start + Math.max(0, a)).toFixed(2), end: +(starts[si] + l.start + Math.min(ld, b)).toFixed(2), text: c.text });
          }
        }
        p.subtitles.cues = [...p.subtitles.cues, ...out].sort((x, y) => x.start - y.start);
        return `Распознано ${cues.length} реплик, в субтитры добавлено ${out.length}`;
      }
      return `Распознано ${cues.length} реплик: ${JSON.stringify(cues.slice(0, 40))}`;
    }
    case 'set_subtitles': {
      if (Array.isArray(input.cues)) p.subtitles.cues = input.cues;
      if (input.style) p.subtitles.style = { ...p.subtitles.style, ...input.style };
      return `Субтитры обновлены (${p.subtitles.cues.length} реплик)`;
    }
    case 'generate_image': {
      const key = ctx.openaiKey || config.openaiKey;
      if (!key) throw new Error('Для генерации картинок нужен ключ OpenAI');
      const m = await generateImageAsset(input.prompt, key, input.size);
      ctx.newAssets.push(m.id);
      return `Изображение создано: assetId=${m.id}`;
    }
    default: throw new Error(`Неизвестный инструмент «${name}»`);
  }
}

export async function generateImageAsset(prompt, key, size = '1536x1024') {
  const res = await fetch(`${config.openaiBase}/v1/images/generations`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-image-1', prompt, size, n: 1 }),
  });
  const text = await res.text();
  if (!res.ok) throw httpError(502, `OpenAI Images: ${text.slice(0, 200).replace(key, '***')}`);
  const j = JSON.parse(text);
  const b64 = j.data?.[0]?.b64_json;
  let buf;
  if (b64) buf = Buffer.from(b64, 'base64');
  else if (j.data?.[0]?.url) buf = Buffer.from(await (await fetch(j.data[0].url)).arrayBuffer());
  else throw httpError(502, 'OpenAI не вернул изображение');
  const file = newUploadName('.png');
  fs.writeFileSync(path.join(dirs.uploads, file), buf);
  return registerFile({ file, name: `ИИ-картинка — ${prompt.slice(0, 40)}.png`, kind: 'image' });
}

export { touch, hasAsset };
