// creallcut — инспектор свойств: слой / сцена / проект / звук / субтитры; меню «Добавить».
import {
  TRANSITIONS, EFFECTS, ANIMS, FONTS, FIT, ASPECTS, BG_THEMES, FONT_LABELS, layerDuration, normalizeBg,
} from './schema.js';
import { state, on, mergeAssets, selectScene, selectLayer, selectAudio, selectCue, selectProject, getAsset } from './store.js';
import { api } from './api.js';
import {
  h, icon, mount, toast, toastError, openModal, confirmDialog, progressBox,
  ctlRange, ctlNum, ctlText, ctlSelect, ctlColor, ctlToggle, ctlSeg, ctlChips, section, fld, emptyState, r1, fmtTime, clamp,
} from './ui.js';
import * as E from './edit.js';
import { pickAssets, chooseAndUpload, openMusicGenerator } from './library.js';
import { player } from './preview.js';

const TRANS_LABEL = {
  none: 'Без перехода', fade: 'Плавное затухание', fadeblack: 'Через чёрный', fadewhite: 'Через белый', dissolve: 'Растворение',
  wipeleft: 'Шторка влево', wiperight: 'Шторка вправо', wipeup: 'Шторка вверх', wipedown: 'Шторка вниз',
  slideleft: 'Сдвиг влево', slideright: 'Сдвиг вправо', slideup: 'Сдвиг вверх', slidedown: 'Сдвиг вниз',
  smoothleft: 'Плавно влево', smoothright: 'Плавно вправо', circleopen: 'Круг (открытие)', circleclose: 'Круг (закрытие)',
  radial: 'Радиальный', pixelize: 'Пикселизация', zoomin: 'Наезд', distance: 'Растворение 2',
};
const EFFECT_LABEL = {
  vhs: 'VHS', glitch: 'Глитч', grayscale: 'Ч/Б', sepia: 'Сепия', vignette: 'Виньетка', blur: 'Размытие', sharpen: 'Резкость',
  warm: 'Тёплый', cool: 'Холодный', contrast: 'Контраст', film: 'Плёнка', mirror: 'Зеркало',
};
const ANIM_LABEL = { none: 'Нет', fade: 'Появление', slideUp: 'Снизу вверх', slideDown: 'Сверху вниз', slideLeft: 'Справа налево', slideRight: 'Слева направо', pop: 'Всплытие', zoom: 'Масштаб' };
const FIT_LABEL = { contain: 'Вписать', cover: 'Заполнить', stretch: 'Растянуть' };
const pct = (v) => `${Math.round(v * 100)}%`;

// ---------- меню «Добавить» ----------
export function openAddSheet() {
  const p = state.project; if (!p) return;
  let m;
  const item = (ic, title, sub, fn) => h('button', { class: 'add-item', onclick: async () => { m.close(); await fn(); } }, h('span', { class: 'add-ic' }, icon(ic, 22)), h('span', {}, h('span', { class: 'add-t' }, title), h('span', { class: 'muted small' }, sub)));
  m = openModal({
    title: 'Добавить', cls: 'add-sheet',
    body: h('div', { class: 'add-grid' },
      item('scene', 'Сцена', 'Новый пустой кадр', () => E.addScene()),
      item('text', 'Текст', 'Заголовок или подпись', () => E.addLayer('text')),
      item('shape', 'Фигура', 'Плашка, рамка, акцент', () => E.addLayer('shape')),
      item('video', 'Видео', 'Из медиатеки или с устройства', async () => { const [a] = await pickAssets({ kinds: ['video'], title: 'Выберите видео' }); if (a) askPlacement(a); }),
      item('image', 'Фото', 'Изображение / картинка', async () => { const [a] = await pickAssets({ kinds: ['image'], title: 'Выберите фото' }); if (a) askPlacement(a); }),
      item('music', 'Аудио из файла', 'Музыка или звук', async () => { const [a] = await pickAssets({ kinds: ['audio'], title: 'Выберите аудио' }); if (a) E.addAssetAs(a); }),
      item('wand', 'Сгенерировать музыку', 'Создаётся на устройстве', () => openMusicGenerator()),
      item('subs', 'Субтитр', 'Реплика на маркере', () => { E.addCue(); window.dispatchEvent(new CustomEvent('creallcut:mode', { detail: 'subs' })); })),
  });
}
function askPlacement(a) {
  if (!state.project.scenes.length) { E.addAssetAs(a, 'scene'); return; }
  let m;
  const opt = (ic, label, where) => h('button', { class: 'btn', onclick: () => { E.addAssetAs(a, where); m.close(); } }, icon(ic, 18), ' ', label);
  m = openModal({ title: `Куда добавить «${a.name}»?`, body: h('div', { class: 'col gap-s' }, opt('scene', 'Новая сцена', 'scene'), opt('layers', 'Слой в текущую сцену', 'layer'), opt('image', 'Фон текущей сцены', 'bg')) });
}

// ---------- сам инспектор ----------
export function mountInspector(root) {
  let mode = 'scene';
  const tabs = h('div', { class: 'itabs' });
  const body = h('div', { class: 'ibody' });
  root.append(tabs, body);
  const MODES = [['layer', 'Слой'], ['scene', 'Сцена'], ['project', 'Проект'], ['audio', 'Звук'], ['subs', 'Титры']];

  const autoMode = () => {
    const k = state.sel.kind;
    mode = k === 'layer' ? 'layer' : k === 'scene' ? 'scene' : k === 'audio' ? 'audio' : k === 'cue' ? 'subs' : (mode === 'layer' ? 'scene' : mode);
  };
  const drawTabs = () => mount(tabs, MODES.map(([k, l]) => h('button', { class: k === mode ? 'on' : '', onclick: () => { mode = k; render(); } }, l)));

  function render() {
    drawTabs();
    const p = state.project; if (!p) return;
    const nodes = mode === 'layer' ? layerPanel(p) : mode === 'scene' ? scenePanel(p) : mode === 'project' ? projectPanel(p) : mode === 'audio' ? audioPanel(p) : subsPanel(p);
    mount(body, nodes);
  }
  const unsubs = [
    on('select', () => { autoMode(); render(); }),
    on('project', (e) => { if (e?.source !== 'inspector') render(); }),
  ];
  const onMode = (e) => { mode = e.detail; render(); };
  window.addEventListener('creallcut:mode', onMode);
  autoMode(); render();
  return () => { unsubs.forEach((u) => u()); window.removeEventListener('creallcut:mode', onMode); };

  // ===== панель слоя =====
  function layerPanel(p) {
    const { sceneId, layerId } = state.sel;
    const L0 = state.sel.kind === 'layer' ? E.getLayer(sceneId, layerId) : null;
    if (!L0) return [emptyState('layers', 'Слой не выбран', 'Выберите слой на таймлайне или добавьте новый.', h('button', { class: 'btn primary', onclick: openAddSheet }, icon('plus', 18), ' Добавить'))];
    const sc = E.getScn(sceneId);
    const U = (patch, key) => E.updateLayer(sceneId, layerId, patch, { coalesce: `L:${layerId}:${key || (typeof patch === 'object' ? Object.keys(patch)[0] : 'f')}`, source: 'inspector' });
    const Ur = (patch) => { E.updateLayer(sceneId, layerId, patch); };
    const L = () => E.getLayer(sceneId, layerId) || L0;
    const out = [];
    out.push(h('div', { class: 'row gap wrap act-row' },
      h('button', { class: 'btn', onclick: () => E.duplicateLayer(sceneId, layerId) }, icon('copy', 18), ' Дубль'),
      h('button', { class: 'btn', onclick: () => { if (!E.splitLayerAtPlayhead(sceneId, layerId)) toast('Маркер должен быть внутри слоя.'); } }, icon('scissors', 18), ' Разрезать'),
      h('button', { class: 'ibtn', 'aria-label': 'Выше', onclick: () => E.moveLayerZ(sceneId, layerId, 1) }, icon('up')),
      h('button', { class: 'ibtn', 'aria-label': 'Ниже', onclick: () => E.moveLayerZ(sceneId, layerId, -1) }, icon('down')),
      h('button', { class: 'ibtn danger', 'aria-label': 'Удалить', onclick: () => E.deleteLayer(sceneId, layerId) }, icon('trash'))));
    out.push(ctlText({ label: 'Название', value: L0.name, onInput: (v) => U({ name: v }, 'name') }));

    if (L0.type === 'text') {
      out.push(section('Текст',
        ctlText({ label: 'Содержимое', value: L0.text, multiline: true, rows: 3, onInput: (v) => U({ text: v }, 'text') }),
        ctlSelect({ label: 'Шрифт', value: L0.font, options: FONTS.map((f) => [f, FONT_LABELS[f]]), onChange: (v) => Ur({ font: v }) }),
        ctlRange({ label: 'Размер', value: L0.fontSize, min: 0.02, max: 0.3, step: 0.005, fmt: (v) => `${(v * 100).toFixed(1)}% кадра`, onInput: (v) => U({ fontSize: v }, 'fs') }),
        ctlColor({ label: 'Цвет текста', value: L0.color, onInput: (v) => U({ color: v }, 'color') }),
        ctlToggle({ label: 'Жирный', value: L0.bold, onChange: (v) => Ur({ bold: v }) }),
        ctlSeg({ label: 'Выравнивание', value: L0.align, options: [['left', 'Слева'], ['center', 'Центр'], ['right', 'Справа']], onChange: (v) => Ur({ align: v }) }),
        ctlSeg({ label: 'По вертикали', value: L0.valign, options: [['top', 'Сверху'], ['middle', 'Середина'], ['bottom', 'Снизу']], onChange: (v) => Ur({ valign: v }) })));
      out.push(section('Обводка и плашка',
        ctlRange({ label: 'Толщина обводки', value: L0.stroke, min: 0, max: 0.3, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%`, onInput: (v) => U({ stroke: v }, 'stroke') }),
        ctlColor({ label: 'Цвет обводки', value: L0.strokeColor, onInput: (v) => U({ strokeColor: v }, 'sc') }),
        ctlToggle({ label: 'Тень', value: L0.shadow, onChange: (v) => Ur({ shadow: v }) }),
        ctlToggle({ label: 'Плашка под текстом', value: !!L0.bg, onChange: (v) => { Ur({ bg: v ? '#000000' : null }); render(); } }),
        L0.bg ? ctlColor({ label: 'Цвет плашки', value: L0.bg, onInput: (v) => U({ bg: v }, 'bg') }) : null,
        L0.bg ? ctlRange({ label: 'Прозрачность плашки', value: L0.bgOpacity, min: 0, max: 1, step: 0.05, fmt: pct, onInput: (v) => U({ bgOpacity: v }, 'bgo') }) : null));
    }
    if (L0.type === 'shape') out.push(section('Фигура', ctlColor({ label: 'Цвет', value: L0.color, onInput: (v) => U({ color: v }, 'color') })));
    if (L0.type === 'video' || L0.type === 'image') {
      const a = getAsset(L0.assetId);
      const media = [
        h('div', { class: 'muted small' }, a ? `Файл: ${a.name}` : 'Файл не выбран или недоступен'),
        h('button', { class: 'btn', onclick: async () => { const [n] = await pickAssets({ kinds: [L0.type], title: 'Заменить файл' }); if (n) { Ur({ assetId: n.id }); E.addAssetToProject(n.id); render(); } } }, icon('refresh', 18), ' Заменить файл'),
        ctlSelect({ label: 'Вписывание', value: L0.fit, options: FIT.map((f) => [f, FIT_LABEL[f]]), onChange: (v) => Ur({ fit: v }) }),
      ];
      if (L0.type === 'video') {
        media.push(
          ctlNum({ label: 'Начало в файле (обрезка in)', unit: 'сек', value: L0.in, min: 0, step: 0.1, onInput: (v) => U({ in: v }, 'in') }),
          ctlRange({ label: 'Скорость', value: L0.speed, min: 0.25, max: 4, step: 0.05, fmt: (v) => `×${v.toFixed(2)}`, onInput: (v) => U({ speed: v }, 'speed') }),
          ctlRange({ label: 'Громкость', value: L0.volume, min: 0, max: 2, step: 0.05, fmt: pct, onInput: (v) => U({ volume: v }, 'vol') }));
        if (a?.duration) media.push(h('button', { class: 'btn ghost', onclick: () => { const need = r1(Math.max(0.1, (a.duration - L().in) / L().speed)); Ur({ duration: need }); if (E.getScn(sceneId).duration < L().start + need) E.updateScene(sceneId, { duration: r1(L().start + need) }); render(); } }, 'Длительность слоя = до конца файла'));
      } else media.push(ctlToggle({ label: 'Медленный наезд (Ken Burns)', value: L0.kenburns, onChange: (v) => Ur({ kenburns: v }) }));
      out.push(section(L0.type === 'video' ? 'Видео' : 'Изображение', ...media));
    }
    out.push(section('Положение и размер',
      ctlRange({ label: 'X', value: L0.x, min: -0.5, max: 1.5, step: 0.005, fmt: pct, onInput: (v) => U({ x: v }, 'x') }),
      ctlRange({ label: 'Y', value: L0.y, min: -0.5, max: 1.5, step: 0.005, fmt: pct, onInput: (v) => U({ y: v }, 'y') }),
      ctlRange({ label: 'Ширина', value: L0.w, min: 0.02, max: 2, step: 0.005, fmt: pct, onInput: (v) => U({ w: v }, 'w') }),
      ctlRange({ label: 'Высота', value: L0.h, min: 0.02, max: 2, step: 0.005, fmt: pct, onInput: (v) => U({ h: v }, 'h') }),
      h('div', { class: 'row gap wrap' },
        h('button', { class: 'btn ghost grow', onclick: () => { Ur({ x: 0, y: 0, w: 1, h: 1 }); render(); } }, 'На весь кадр'),
        h('button', { class: 'btn ghost grow', onclick: () => { Ur({ x: (1 - L().w) / 2 }); render(); } }, 'По центру X'),
        h('button', { class: 'btn ghost grow', onclick: () => { Ur({ y: (1 - L().h) / 2 }); render(); } }, 'По центру Y'))));
    out.push(section('Время и прозрачность',
      ctlNum({ label: 'Старт в сцене', unit: 'сек', value: L0.start, min: 0, step: 0.1, onInput: (v) => U({ start: v }, 'start') }),
      ctlToggle({ label: 'До конца сцены', value: L0.duration == null, onChange: (v) => { Ur({ duration: v ? null : r1(layerDuration(L(), sc)) }); render(); } }),
      L0.duration != null ? ctlNum({ label: 'Длительность', unit: 'сек', value: L0.duration, min: 0.1, step: 0.1, onInput: (v) => U({ duration: v }, 'dur') }) : null,
      ctlRange({ label: 'Прозрачность', value: L0.opacity, min: 0, max: 1, step: 0.01, fmt: pct, onInput: (v) => U({ opacity: v }, 'op') })));
    out.push(section('Анимация',
      ctlSelect({ label: 'Появление', value: L0.anim.in, options: ANIMS.map((a) => [a, ANIM_LABEL[a]]), onChange: (v) => Ur((l) => { l.anim.in = v; }) }),
      ctlSelect({ label: 'Исчезновение', value: L0.anim.out, options: ANIMS.map((a) => [a, ANIM_LABEL[a]]), onChange: (v) => Ur((l) => { l.anim.out = v; }) }),
      ctlRange({ label: 'Длительность анимации', value: L0.anim.duration, min: 0.1, max: 3, step: 0.05, fmt: (v) => `${v.toFixed(2)} с`, onInput: (v) => U((l) => { l.anim.duration = v; }, 'ad') })));
    return out;
  }

  // ===== панель сцены =====
  function scenePanel(p) {
    const sid = E.currentSceneId();
    const S0 = sid ? E.getScn(sid) : null;
    if (!S0) return [emptyState('scene', 'Нет сцен', 'Добавьте первую сцену — на ней размещаются видео, текст и фигуры.', h('button', { class: 'btn primary', onclick: () => E.addScene() }, icon('plus', 18), ' Добавить сцену'))];
    const U = (patch, key) => E.updateScene(sid, patch, { coalesce: `S:${sid}:${key}`, source: 'inspector' });
    const Ur = (patch) => E.updateScene(sid, patch);
    const out = [];
    out.push(h('div', { class: 'row gap wrap act-row' },
      h('button', { class: 'btn', onclick: () => E.addScene() }, icon('plus', 18), ' Сцена'),
      h('button', { class: 'btn', onclick: () => E.duplicateScene(sid) }, icon('copy', 18), ' Дубль'),
      h('button', { class: 'btn', onclick: () => { if (!E.splitSceneAtPlayhead()) toast('Маркер должен быть внутри сцены (не у самого края).'); } }, icon('scissors', 18), ' Разрезать'),
      h('button', { class: 'ibtn', 'aria-label': 'Влево', onclick: () => E.moveScene(sid, -1) }, icon('left')),
      h('button', { class: 'ibtn', 'aria-label': 'Вправо', onclick: () => E.moveScene(sid, 1) }, icon('right')),
      h('button', { class: 'ibtn danger', 'aria-label': 'Удалить', onclick: async () => { if (await confirmDialog(`Удалить сцену «${S0.name}»?`, { danger: true, okLabel: 'Удалить' })) E.deleteScene(sid); } }, icon('trash'))));
    out.push(ctlText({ label: 'Название', value: S0.name, onInput: (v) => U({ name: v }, 'name') }));
    out.push(ctlNum({ label: 'Длительность', unit: 'сек', value: S0.duration, min: 0.3, step: 0.1, onInput: (v) => U({ duration: v }, 'dur') }));

    const bg = S0.bg;
    const setBg = (patch, key) => E.updateScene(sid, (s) => { s.bg = normalizeBg({ ...s.bg, ...patch }); }, key ? { coalesce: `S:${sid}:bg:${key}`, source: 'inspector' } : {});
    const themeGrid = h('div', { class: 'themes' }, Object.entries(BG_THEMES).map(([k, t]) => h('button', {
      class: `theme${bg.theme === k ? ' on' : ''}`, 'aria-label': k, title: k,
      style: { background: `linear-gradient(135deg, ${t.color}, ${t.color2}, ${t.color3})` },
      onclick: () => { setBg({ type: 'gradient', theme: k, color: t.color, color2: t.color2, color3: t.color3 }); render(); },
    })));
    const bgNodes = [ctlSeg({ label: 'Тип фона', value: bg.type, options: [['gradient', 'Градиент'], ['color', 'Цвет'], ['asset', 'Файл']], onChange: (v) => { setBg({ type: v }); render(); } })];
    if (bg.type === 'gradient') bgNodes.push(fld('Тема', themeGrid),
      ctlColor({ label: 'Цвет 1', value: bg.color, onInput: (v) => setBg({ theme: null, color: v }, 'c1') }),
      ctlColor({ label: 'Цвет 2', value: bg.color2, onInput: (v) => setBg({ theme: null, color2: v }, 'c2') }),
      ctlColor({ label: 'Цвет 3', value: bg.color3, onInput: (v) => setBg({ theme: null, color3: v }, 'c3') }),
      ctlRange({ label: 'Угол', value: bg.angle, min: 0, max: 360, step: 5, fmt: (v) => `${v}°`, onInput: (v) => setBg({ angle: v }, 'ang') }),
      ctlToggle({ label: 'Анимированный', value: bg.animated, onChange: (v) => setBg({ animated: v }) }));
    if (bg.type === 'color') bgNodes.push(ctlColor({ label: 'Цвет', value: bg.color, onInput: (v) => setBg({ theme: null, color: v }, 'c1') }));
    if (bg.type === 'asset') {
      const a = getAsset(bg.assetId);
      bgNodes.push(h('div', { class: 'muted small' }, a ? `Файл: ${a.name}` : 'Файл не выбран'),
        h('button', { class: 'btn', onclick: async () => { const [n] = await pickAssets({ kinds: ['image', 'video'], title: 'Фон: выберите файл' }); if (n) { setBg({ type: 'asset', assetId: n.id }); E.addAssetToProject(n.id); render(); } } }, icon('image', 18), ' Выбрать файл'),
        ctlToggle({ label: 'Медленный наезд', value: bg.kenburns, onChange: (v) => setBg({ kenburns: v }) }),
        ctlRange({ label: 'Размытие', value: bg.blur, min: 0, max: 60, step: 1, fmt: (v) => String(v), onInput: (v) => setBg({ blur: v }, 'blur') }));
    }
    bgNodes.push(ctlRange({ label: 'Затемнение', value: bg.dim, min: 0, max: 0.9, step: 0.05, fmt: pct, onInput: (v) => setBg({ dim: v }, 'dim') }),
      h('button', { class: 'btn ghost', onclick: () => { E.updateProject((pr) => { pr.scenes.forEach((s) => { s.bg = JSON.parse(JSON.stringify(E.getScn(sid).bg)); }); }); toast('Фон применён ко всем сценам', { type: 'ok' }); } }, 'Применить фон ко всем сценам'));
    out.push(section('Фон', ...bgNodes));

    const idx = p.scenes.findIndex((s) => s.id === sid);
    out.push(section('Переход в следующую сцену',
      idx >= p.scenes.length - 1 ? h('div', { class: 'muted small' }, 'У последней сцены перехода нет.') : null,
      ctlSelect({ label: 'Тип', value: S0.transition.type, options: TRANSITIONS.map((t) => [t, TRANS_LABEL[t] || t]), onChange: (v) => Ur((s) => { s.transition.type = v; }) }),
      S0.transition.type !== 'none' ? ctlRange({ label: 'Длительность', value: S0.transition.duration, min: 0.1, max: 3, step: 0.05, fmt: (v) => `${v.toFixed(2)} с`, onInput: (v) => U((s) => { s.transition.duration = v; }, 'tdur') }) : null));
    out.push(section('Эффекты сцены', ctlChips({ values: S0.effects, options: EFFECTS.map((e) => [e, EFFECT_LABEL[e]]), onChange: (v) => Ur({ effects: v }) })));
    return out;
  }

  // ===== панель проекта =====
  function projectPanel(p) {
    const U = (patch, key) => E.updateProject(patch, { coalesce: `P:${key}`, source: 'inspector' });
    const sub = p.subtitles.style;
    const cur = E.aspectOf(p);
    return [
      ctlText({ label: 'Название проекта', value: p.name, onInput: (v) => U({ name: v }, 'name') }),
      ctlSeg({ label: 'Формат', value: Object.keys(ASPECTS).includes(cur) ? cur : '', options: Object.keys(ASPECTS).map((k) => [k, k]), onChange: (v) => { E.setAspect(v); } }),
      h('div', { class: 'muted small' }, `Размер: ${p.width}×${p.height}`),
      ctlSelect({ label: 'Частота кадров', value: String(p.fps), options: [['24', '24 fps'], ['25', '25 fps'], ['30', '30 fps'], ['60', '60 fps']], onChange: (v) => E.updateProject({ fps: +v }) }),
      section('Эффекты на весь ролик', ctlChips({ values: p.effects, options: EFFECTS.map((e) => [e, EFFECT_LABEL[e]]), onChange: (v) => E.updateProject({ effects: v }) })),
      section('Стиль субтитров',
        ctlRange({ label: 'Размер', value: sub.fontSize, min: 0.02, max: 0.12, step: 0.005, fmt: (v) => `${(v * 100).toFixed(1)}%`, onInput: (v) => E.updateProject((pr) => { pr.subtitles.style.fontSize = v; }, { coalesce: 'sub:fs', source: 'inspector' }) }),
        ctlRange({ label: 'Положение по вертикали', value: sub.y, min: 0.05, max: 0.97, step: 0.01, fmt: pct, onInput: (v) => E.updateProject((pr) => { pr.subtitles.style.y = v; }, { coalesce: 'sub:y', source: 'inspector' }) }),
        ctlColor({ label: 'Цвет', value: sub.color, onInput: (v) => E.updateProject((pr) => { pr.subtitles.style.color = v; }, { coalesce: 'sub:c', source: 'inspector' }) }),
        ctlToggle({ label: 'Плашка под субтитрами', value: sub.box, onChange: (v) => E.updateProject((pr) => { pr.subtitles.style.box = v; }) })),
    ];
  }

  // ===== панель звука =====
  function audioPanel(p) {
    const out = [h('div', { class: 'row gap wrap act-row' },
      h('button', { class: 'btn primary', onclick: async () => { const [a] = await pickAssets({ kinds: ['audio'], title: 'Выберите аудио' }); if (a) E.addAssetAs(a); } }, icon('music', 18), ' Из файла'),
      h('button', { class: 'btn', onclick: () => openMusicGenerator() }, icon('wand', 18), ' Сгенерировать'))];
    if (!p.audio.length) { out.push(emptyState('music', 'Нет аудио-дорожек', 'Добавьте музыку из файла или сгенерируйте на сервере.')); return out; }
    out.push(h('div', { class: 'chips' }, p.audio.map((a) => h('button', { class: `chip${state.sel.audioId === a.id && state.sel.kind === 'audio' ? ' on' : ''}`, onclick: () => selectAudio(a.id) }, a.name))));
    const A0 = p.audio.find((a) => a.id === state.sel.audioId) || (state.sel.kind === 'audio' ? null : p.audio[0]);
    if (!A0) return out;
    const id = A0.id;
    const U = (patch, key) => E.updateAudio(id, patch, { coalesce: `A:${id}:${key}`, source: 'inspector' });
    out.push(
      h('div', { class: 'row gap wrap act-row' },
        h('button', { class: 'btn', onclick: () => E.duplicateAudio(id) }, icon('copy', 18), ' Дубль'),
        h('button', { class: 'btn', onclick: () => { if (!E.splitAudioAtPlayhead(id)) toast('Маркер должен быть внутри дорожки.'); } }, icon('scissors', 18), ' Разрезать'),
        h('button', { class: 'ibtn danger', 'aria-label': 'Удалить', onclick: () => E.deleteAudio(id) }, icon('trash'))),
      ctlText({ label: 'Название', value: A0.name, onInput: (v) => U({ name: v }, 'name') }),
      ctlRange({ label: 'Громкость', value: A0.volume, min: 0, max: 1.5, step: 0.05, fmt: pct, onInput: (v) => U({ volume: v }, 'vol') }),
      ctlNum({ label: 'Старт на таймлайне', unit: 'сек', value: A0.start, min: 0, step: 0.1, onInput: (v) => U({ start: v }, 'start') }),
      ctlNum({ label: 'Начать с позиции файла', unit: 'сек', value: A0.in, min: 0, step: 0.1, onInput: (v) => U({ in: v }, 'in') }),
      ctlToggle({ label: 'До конца ролика', value: A0.duration == null, onChange: (v) => { E.updateAudio(id, { duration: v ? null : 10 }); render(); } }),
      A0.duration != null ? ctlNum({ label: 'Длительность', unit: 'сек', value: A0.duration, min: 0.1, step: 0.1, onInput: (v) => U({ duration: v }, 'dur') }) : null,
      ctlRange({ label: 'Нарастание (fade in)', value: A0.fadeIn, min: 0, max: 10, step: 0.1, fmt: (v) => `${v.toFixed(1)} с`, onInput: (v) => U({ fadeIn: v }, 'fi') }),
      ctlRange({ label: 'Затухание (fade out)', value: A0.fadeOut, min: 0, max: 10, step: 0.1, fmt: (v) => `${v.toFixed(1)} с`, onInput: (v) => U({ fadeOut: v }, 'fo') }),
      ctlToggle({ label: 'Зациклить', value: A0.loop, onChange: (v) => E.updateAudio(id, { loop: v }) }));
    return out;
  }

  // ===== панель субтитров =====
  function subsPanel(p) {
    const cues = p.subtitles.cues;
    const out = [h('div', { class: 'row gap wrap act-row' },
      h('button', { class: 'btn primary', onclick: () => E.addCue() }, icon('plus', 18), ' Реплика на маркере'),
      h('button', { class: 'btn', onclick: () => autoSubs(p) }, icon('wand', 18), ' Авто-субтитры'),
      cues.length ? h('button', { class: 'btn ghost', onclick: async () => { if (await confirmDialog('Удалить все субтитры?', { danger: true, okLabel: 'Удалить' })) E.setCues([], true); } }, 'Очистить') : null)];
    if (!cues.length) { out.push(emptyState('subs', 'Субтитров нет', 'Добавьте реплики вручную или распознайте речь в видео автоматически (нужен ключ OpenAI).')); return out; }
    cues.forEach((c, i) => {
      const on_ = state.sel.kind === 'cue' && state.sel.cueIdx === i;
      const setT = (patch) => E.updateCue(i, patch, { coalesce: `C:${i}`, source: 'inspector' });
      out.push(h('div', { class: `cue-row${on_ ? ' on' : ''}` },
        h('div', { class: 'row gap' },
          h('button', { class: 'btn ghost', onclick: () => { selectCue(i); player.seek(c.start + 0.01); } }, fmtTime(c.start)),
          h('input', { type: 'number', step: '0.1', min: '0', value: c.start, 'aria-label': 'Начало', onchange: (e) => { const n = E.updateCue(i, { start: +e.target.value || 0, end: Math.max(c.end, (+e.target.value || 0) + 0.2) }); if (n >= 0) selectCue(n); } }),
          h('input', { type: 'number', step: '0.1', min: '0', value: c.end, 'aria-label': 'Конец', onchange: (e) => E.updateCue(i, { end: Math.max(c.start + 0.1, +e.target.value || 0) }) }),
          h('button', { class: 'ibtn danger', 'aria-label': 'Удалить', onclick: () => E.deleteCue(i) }, icon('trash', 20))),
        h('textarea', { rows: 2, value: c.text, 'aria-label': 'Текст', oninput: (e) => { if (e.target.value.trim()) setT({ text: e.target.value }); } })));
    });
    return out;
  }

  async function autoSubs(p) {
    const ids = E.projectAssetIds(p).map(getAsset).filter((a) => a && (a.kind === 'video' || a.kind === 'audio') && a.hasAudio !== false);
    if (!ids.length) { toast('Сначала добавьте в проект видео или аудио со звуком.', { type: 'error' }); return; }
    let assetId = ids[0].id; let lang = 'ru';
    const m = openModal({
      title: 'Авто-субтитры',
      body: h('div', { class: 'col gap' },
        h('div', { class: 'muted small' }, 'Речь распознаётся через Whisper (OpenAI). Нужен ключ OpenAI в настройках или на сервере. Реплики сдвигаются на таймлайн по положению файла в проекте.'),
        ctlSelect({ label: 'Источник речи', value: assetId, options: ids.map((a) => [a.id, a.name]), onChange: (v) => { assetId = v; } }),
        ctlSelect({ label: 'Язык', value: lang, options: [['ru', 'Русский'], ['en', 'Английский'], ['', 'Определить автоматически'], ['uk', 'Украинский'], ['de', 'Немецкий'], ['es', 'Испанский'], ['fr', 'Французский']], onChange: (v) => { lang = v; } })),
      actions: [{ label: 'Отмена', kind: 'ghost' }, {
        label: 'Распознать', kind: 'primary', onClick: async () => {
          const box = progressBox('Распознаю речь…'); box.set(0.4, 'Это может занять минуту');
          try {
            const r = await api.transcribe({ assetId, language: lang });
            box.close();
            const mapped = E.mapCuesToTimeline(state.project, assetId, r.cues || []);
            if (!mapped.cues.length) { toast('Речь не найдена.', { type: 'error' }); return true; }
            let replace = true;
            if (state.project.subtitles.cues.length) replace = await confirmDialog(`Найдено реплик: ${mapped.cues.length}. Заменить существующие субтитры? («Нет» — добавить к ним)`, { okLabel: 'Заменить', cancelLabel: 'Добавить' });
            E.setCues(mapped.cues, replace);
            toast(`Субтитры добавлены: ${mapped.cues.length}${mapped.used ? '' : ' (файл не стоит на таймлайне — время взято как есть)'}`, { type: 'ok' });
          } catch (e) { box.close(); toastError(e, 'Не удалось распознать:'); return false; }
          return true;
        },
      }],
    });
    void m;
  }
}
