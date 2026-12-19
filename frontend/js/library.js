// creallcut — медиатека, материалы проекта, загрузка с прогрессом, выбор файла, генерация музыки/картинок.
import { api, uploadAssets, loadAssets, assetThumbUrl, assetFullUrl, assetPlayUrl } from './api.js';
import { state, on, mergeAssets, removeAsset, getAsset } from './store.js';
import {
  h, icon, toast, toastError, openModal, confirmDialog, promptDialog, progressBox, pickFiles, mount, fmtClock, fmtSize, emptyState,
  ctlSelect, ctlNum,
} from './ui.js';
import * as E from './edit.js';
import { totalDuration } from './schema.js';

const KIND_LABEL = { video: 'Видео', image: 'Фото', audio: 'Аудио' };
const KIND_ICON = { video: 'video', image: 'image', audio: 'music' };

// ---------- загрузка ----------
export async function uploadFlow(files, { addToProject = false } = {}) {
  if (!files?.length) return [];
  const names = files.length === 1 ? files[0].name : `${files.length} файла(ов)`;
  let job = null;
  const box = progressBox(`Загрузка: ${names}`, { onCancel: () => job?.abort() });
  try {
    job = uploadAssets(files, (f, l, t) => box.set(f, `${Math.round(f * 100)}% · ${fmtSize(l)} из ${fmtSize(t)}`));
    const assets = await job;
    box.close();
    if (addToProject && state.project) for (const a of assets) E.addAssetToProject(a.id);
    toast(`Загружено: ${assets.length}`, { type: 'ok' });
    return assets;
  } catch (e) {
    box.close();
    if (!/отменена/i.test(e.message)) toastError(e, 'Не удалось загрузить:'); else toast('Загрузка отменена');
    return [];
  }
}
export async function chooseAndUpload(opts = {}) {
  const files = await pickFiles('video/*,image/*,audio/*', true);
  return uploadFlow(files, opts);
}

// ---------- карточки ----------
function thumb(a, big = false) {
  const url = assetThumbUrl(a);
  const wrap = h('div', { class: `thumb${big ? ' big' : ''} k-${a.kind}` });
  if (url) {
    const img = h('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => { img.remove(); wrap.prepend(h('div', { class: 'thumb-ic' }, icon(KIND_ICON[a.kind], 26))); });
    wrap.append(img);
  } else wrap.append(h('div', { class: 'thumb-ic' }, icon(KIND_ICON[a.kind] || 'film', 26)));
  if (a.duration > 0) wrap.append(h('span', { class: 'dur' }, fmtClock(a.duration)));
  if (a.kind === 'video' && (a.proxyStatus === 'pending')) wrap.append(h('span', { class: 'badge warn' }, 'оптимизация'));
  return wrap;
}
function assetMeta(a) {
  const parts = [KIND_LABEL[a.kind] || a.kind];
  if (a.width && a.height) parts.push(`${a.width}×${a.height}`);
  if (a.size) parts.push(fmtSize(a.size));
  return parts.join(' · ');
}
export function assetCard(a, { onClick, selected = false } = {}) {
  return h('button', { class: `acard${selected ? ' on' : ''}`, onclick: () => onClick?.(a), title: a.name },
    thumb(a), h('div', { class: 'acard-name' }, a.name), h('div', { class: 'acard-meta muted small' }, assetMeta(a)));
}
function assetRow(a, { onClick, right } = {}) {
  return h('div', { class: 'arow' },
    h('button', { class: 'arow-main', onclick: () => onClick?.(a) }, thumb(a),
      h('div', { class: 'arow-text' }, h('div', { class: 'arow-name' }, a.name), h('div', { class: 'muted small' }, assetMeta(a)))),
    right || null);
}

// ---------- выбор из медиатеки ----------
export function pickAssets({ kinds = ['video', 'image', 'audio'], multiple = false, title = 'Выберите файл' } = {}) {
  return new Promise((resolve) => {
    let done = false; const chosen = new Set(); let filter = kinds.length === 1 ? kinds[0] : 'all';
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const grid = h('div', { class: 'agrid' }); const filters = h('div', { class: 'chips' });
    const doneBtn = { label: 'Выбрать', kind: 'primary', onClick: () => { finish([...chosen].map(getAsset).filter(Boolean)); } };
    const m = openModal({
      title, wide: true, onClose: () => finish([]), cls: 'tall',
      body: h('div', { class: 'col gap' },
        h('div', { class: 'row gap wrap' },
          h('button', { class: 'btn primary', onclick: async () => { const a = await chooseAndUpload({ addToProject: true }); const ok = a.filter((x) => kinds.includes(x.kind)); if (ok.length) { if (!multiple) { finish(ok.slice(0, 1)); m.close(); } else { ok.forEach((x) => chosen.add(x.id)); draw(); } } } }, icon('upload', 18), ' Загрузить'),
          h('button', { class: 'btn ghost', onclick: () => refresh() }, icon('refresh', 18), ' Обновить')),
        kinds.length > 1 ? filters : null, grid),
      actions: multiple ? [{ label: 'Отмена', kind: 'ghost' }, doneBtn] : [{ label: 'Отмена', kind: 'ghost' }],
    });
    const draw = () => {
      if (kinds.length > 1) mount(filters, [['all', 'Все'], ...kinds.map((k) => [k, KIND_LABEL[k]])].map(([k, l]) => h('button', { class: `chip${filter === k ? ' on' : ''}`, onclick: () => { filter = k; draw(); } }, l)));
      const list = [...state.assets.values()].filter((a) => kinds.includes(a.kind) && (filter === 'all' || a.kind === filter)).sort((a, b) => b.createdAt - a.createdAt);
      mount(grid, list.length ? list.map((a) => assetCard(a, {
        selected: chosen.has(a.id),
        onClick: () => { if (multiple) { chosen.has(a.id) ? chosen.delete(a.id) : chosen.add(a.id); draw(); } else { finish([a]); m.close(); } },
      })) : emptyState('folder', 'Здесь пока пусто', 'Загрузите файлы с устройства — они сохранятся на устройстве и будут доступны в любом проекте.'));
    };
    const refresh = async () => { try { await loadAssets(); } catch (e) { toastError(e); } draw(); };
    draw(); refresh();
  });
}

// ---------- детали ассета ----------
export function openAssetSheet(a, { inProject = false } = {}) {
  let preview;
  if (a.kind === 'video') preview = h('video', { class: 'asset-prev', controls: true, playsinline: true, preload: 'metadata', src: assetPlayUrl(a), poster: assetThumbUrl(a) || null });
  else if (a.kind === 'image') preview = h('img', { class: 'asset-prev', src: assetFullUrl(a), alt: a.name });
  else preview = h('audio', { class: 'asset-prev-a', controls: true, src: assetFullUrl(a) });
  const stop = () => { try { preview.pause?.(); } catch { /* ignore */ } };
  const acts = [];
  const hasProject = !!state.project;
  if (hasProject) {
    if (a.kind === 'audio') acts.push(['music', 'Добавить как музыку', () => E.addAssetAs(a)]);
    else {
      acts.push(['scene', 'Новая сцена с этим файлом', () => E.addAssetAs(a, 'scene')]);
      acts.push(['layers', 'Слой в текущую сцену', () => E.addAssetAs(a, 'layer')]);
      acts.push(['image', 'Фоном текущей сцены', () => E.addAssetAs(a, 'bg')]);
    }
    if (!inProject) acts.push(['plus', 'Только добавить в материалы', () => E.addAssetToProject(a.id)]);
    else if (E.assetUsage(state.project, a.id) === 0) acts.push(['trash', 'Убрать из материалов', () => E.removeAssetFromProject(a.id)]);
  }
  const m = openModal({
    title: a.name, wide: true, onClose: stop,
    body: h('div', { class: 'col gap' }, preview,
      h('div', { class: 'muted small' }, assetMeta(a) + (a.duration ? ` · ${fmtClock(a.duration)}` : '') + (a.hasAudio === false ? ' · без звука' : '')),
      h('div', { class: 'col gap-s' }, acts.map(([ic, label, fn]) => h('button', { class: 'btn', onclick: () => { stop(); fn(); m.close(); toast('Готово', { type: 'ok' }); } }, icon(ic, 18), ' ', label))),
      h('button', {
        class: 'btn danger-ghost', onclick: async () => {
          const used = hasProject ? E.assetUsage(state.project, a.id) : 0;
          if (!(await confirmDialog(`Удалить «${a.name}» с устройства навсегда?${used ? `\nФайл используется в проекте (${used} шт.) — там он пропадёт.` : ''}`, { danger: true, okLabel: 'Удалить' }))) return;
          try { await api.deleteAsset(a.id); removeAsset(a.id); stop(); m.close(); toast('Файл удалён'); } catch (e) { toastError(e); }
        },
      }, icon('trash', 18), ' Удалить с устройства')),
  });
}

// ---------- экран «Медиатека» (главное меню) ----------
export function mountLibraryScreen(root) {
  let filter = 'all'; let loading = true; let err = '';
  const grid = h('div', { class: 'agrid' }); const filters = h('div', { class: 'chips' });
  const draw = () => {
    mount(filters, [['all', 'Все'], ['video', 'Видео'], ['image', 'Фото'], ['audio', 'Аудио']].map(([k, l]) => h('button', { class: `chip${filter === k ? ' on' : ''}`, onclick: () => { filter = k; draw(); } }, l)));
    const list = [...state.assets.values()].filter((a) => filter === 'all' || a.kind === filter).sort((a, b) => b.createdAt - a.createdAt);
    if (err) mount(grid, h('div', { class: 'banner err span-all' }, icon('alert', 20), h('div', {}, err)));
    else if (loading && !list.length) mount(grid, h('div', { class: 'muted center span-all' }, 'Загрузка…'));
    else mount(grid, list.length ? list.map((a) => assetCard(a, { onClick: () => openAssetSheet(a) })) : emptyState('folder', 'Медиатека пуста', 'Загрузите видео, фото или музыку — они сохранятся на вашем сервере.'));
  };
  const refresh = async () => { loading = true; err = ''; draw(); try { await loadAssets(); } catch (e) { err = e.message; } loading = false; draw(); };
  root.append(
    h('div', { class: 'row gap wrap' },
      h('button', { class: 'btn primary', onclick: async () => { await chooseAndUpload(); draw(); } }, icon('upload', 18), ' Загрузить файлы'),
      h('button', { class: 'btn ghost', onclick: refresh }, icon('refresh', 18), ' Обновить')),
    filters, grid);
  const un = on('assets', draw);
  draw(); refresh();
  return () => un();
}

// ---------- вкладка «Материалы» проекта ----------
export function mountMaterials(root) {
  const list = h('div', { class: 'col gap-s' });
  const draw = () => {
    const p = state.project; if (!p) return;
    const ids = E.projectAssetIds(p);
    const items = ids.map((id) => ({ id, a: getAsset(id) }));
    mount(list, items.length ? items.map(({ id, a }) => (a
      ? assetRow(a, { onClick: () => openAssetSheet(a, { inProject: true }), right: h('button', { class: 'ibtn', 'aria-label': 'Действия', onclick: () => openAssetSheet(a, { inProject: true }) }, icon('more')) })
      : h('div', { class: 'arow missing' }, h('div', { class: 'arow-text' }, h('div', { class: 'arow-name' }, 'Файл недоступен'), h('div', { class: 'muted small' }, `${id} — не найден на сервере`)))))
      : emptyState('folder', 'В проекте пока нет материалов', 'Загрузите файлы или выберите из медиатеки. Их можно упоминать в чате через @.'));
  };
  root.append(
    h('div', { class: 'pane-head' }, h('h2', {}, 'Материалы проекта')),
    h('div', { class: 'row gap wrap' },
      h('button', { class: 'btn primary grow', onclick: async () => { await chooseAndUpload({ addToProject: true }); } }, icon('upload', 18), ' Загрузить'),
      h('button', { class: 'btn grow', onclick: async () => { const r = await pickAssets({ multiple: true, title: 'Из медиатеки' }); r.forEach((a) => E.addAssetToProject(a.id)); if (r.length) toast(`Добавлено: ${r.length}`, { type: 'ok' }); } }, icon('folder', 18), ' Из медиатеки')),
    h('div', { class: 'row gap wrap' },
      h('button', { class: 'btn ghost grow', onclick: () => openMusicGenerator() }, icon('music', 18), ' Музыка'),
      h('button', { class: 'btn ghost grow', onclick: () => openImageGenerator() }, icon('wand', 18), ' AI-картинка')),
    list);
  const un = [on('project', (e) => { if (e?.source !== 'inspector') draw(); }), on('assets', draw)];
  draw();
  return () => un.forEach((u) => u());
}

// ---------- генерация музыки ----------
export const MUSIC_STYLES = [['chill', 'Спокойная'], ['epic', 'Эпичная'], ['retro', 'Ретро'], ['upbeat', 'Бодрая'], ['dark', 'Мрачная'], ['happy', 'Весёлая']];
export function openMusicGenerator() {
  if (!state.project) return;
  const total = Math.max(5, Math.round(totalDuration(state.project) || 0));
  const o = { style: 'chill', duration: Math.min(120, Math.max(10, total || 30)), bpm: 0 };
  const m = openModal({
    title: 'Сгенерировать музыку',
    body: h('div', { class: 'col gap' },
      ctlSelect({ label: 'Стиль', value: o.style, options: MUSIC_STYLES, onChange: (v) => { o.style = v; } }),
      ctlNum({ label: 'Длительность', unit: 'сек', value: o.duration, min: 5, max: 300, step: 1, onInput: (v) => { o.duration = v; } }),
      ctlNum({ label: 'Темп (BPM), необязательно', value: 0, min: 0, max: 220, step: 1, onInput: (v) => { o.bpm = v; }, hint: '0 — подобрать автоматически' }),
      h('div', { class: 'muted small' }, 'Музыка создаётся прямо на устройстве и добавится как аудио-дорожка.')),
    actions: [{ label: 'Отмена', kind: 'ghost' }, {
      label: 'Создать', kind: 'primary', onClick: async () => {
        const box = progressBox('Создаю музыку…'); box.set(0.3, 'Синтез музыки…');
        try {
          const a = await api.music({ style: o.style, duration: Math.round(o.duration), bpm: o.bpm >= 40 ? o.bpm : undefined });
          mergeAssets([a]); E.addAudioFromAsset(a); box.close(); toast('Музыка добавлена', { type: 'ok' });
        } catch (e) { box.close(); toastError(e, 'Не удалось создать музыку:'); return false; }
        return true;
      },
    }],
  });
  return m;
}

// ---------- AI-картинка ----------
export function openImageGenerator() {
  if (!state.project) return;
  openModal({
    title: 'Картинка по описанию',
    body: h('div', { class: 'col gap' }, h('div', { class: 'muted small' }, 'Нужен ключ OpenAI (в настройках) .')),
    actions: [{ label: 'Закрыть', kind: 'ghost' }, {
      label: 'Описать…', kind: 'primary', onClick: async () => {
        const prompt = await promptDialog('Опишите картинку', '', { placeholder: 'Неоновый город ночью, киберпанк', multiline: true, okLabel: 'Создать' });
        if (!prompt || !prompt.trim()) return false;
        const box = progressBox('Генерирую картинку…'); box.set(0.3, 'Это может занять до минуты');
        try { const a = await api.aiImage({ prompt: prompt.trim() }); mergeAssets([a]); E.addAssetToProject(a.id); box.close(); toast('Картинка добавлена в материалы', { type: 'ok' }); } catch (e) { box.close(); toastError(e, 'Не удалось создать картинку:'); }
        return true;
      },
    }],
  });
}
