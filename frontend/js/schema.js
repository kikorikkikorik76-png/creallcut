// creallcut — единая схема проекта.
// Этот файл — ES-модуль без DOM-зависимостей. Его используют И браузер (frontend),
// И сервер (backend импортирует ../../frontend/js/schema.js), поэтому правила
// нормализации проекта в редакторе и при рендере всегда совпадают.

export const SCHEMA_VERSION = 1;

export const TRANSITIONS = [
  'none', 'fade', 'fadeblack', 'fadewhite', 'dissolve',
  'wipeleft', 'wiperight', 'wipeup', 'wipedown',
  'slideleft', 'slideright', 'slideup', 'slidedown',
  'smoothleft', 'smoothright', 'circleopen', 'circleclose',
  'radial', 'pixelize', 'zoomin', 'distance',
];

export const EFFECTS = [
  'vhs', 'glitch', 'grayscale', 'sepia', 'vignette', 'blur',
  'sharpen', 'warm', 'cool', 'contrast', 'film', 'mirror',
];

export const ANIMS = ['none', 'fade', 'slideUp', 'slideDown', 'slideLeft', 'slideRight', 'pop', 'zoom'];

export const FONTS = ['sans', 'serif', 'mono', 'display'];

export const FIT = ['contain', 'cover', 'stretch'];

export const ASPECTS = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
};

// Готовые тематические фоны (градиенты). AI и пользователь могут ссылаться на них по имени.
export const BG_THEMES = {
  neon:    { color: '#0a0220', color2: '#7a2cff', color3: '#00d4ff' },
  fire:    { color: '#1a0000', color2: '#ff3b00', color3: '#ffb300' },
  ocean:   { color: '#001a33', color2: '#0077b6', color3: '#00e5ff' },
  space:   { color: '#02010a', color2: '#1b1464', color3: '#8e2de2' },
  forest:  { color: '#04140a', color2: '#1b5e20', color3: '#a5d6a7' },
  sunset:  { color: '#2b0a3d', color2: '#ff5e62', color3: '#ffc371' },
  cyber:   { color: '#05050f', color2: '#ff00a8', color3: '#00f0ff' },
  gold:    { color: '#120d00', color2: '#b8860b', color3: '#ffe27a' },
  mono:    { color: '#0b0b0f', color2: '#2a2a35', color3: '#5a5a6e' },
  ice:     { color: '#06121f', color2: '#4fc3f7', color3: '#e1f5fe' },
};

let _idCounter = 0;
export function uid(prefix = 'id') {
  _idCounter += 1;
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}${_idCounter.toString(36)}${rnd}`;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v, d, min = -Infinity, max = Infinity) => {
  const n = isNum(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : d);
  return Math.min(max, Math.max(min, n));
};
const str = (v, d = '') => (typeof v === 'string' ? v : d);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const color = (v, d) => (typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim()) ? v.trim() : d);

export function defaultBg(over = {}) {
  return normalizeBg({ type: 'gradient', theme: 'neon', animated: true, ...over });
}

export function normalizeBg(b = {}) {
  const theme = BG_THEMES[b.theme] ? b.theme : null;
  const t = theme ? BG_THEMES[theme] : BG_THEMES.neon;
  return {
    type: oneOf(b.type, ['color', 'gradient', 'asset'], 'gradient'),
    theme,
    color: color(b.color, t.color),
    color2: color(b.color2, t.color2),
    color3: color(b.color3, t.color3),
    angle: num(b.angle, 45, 0, 360),
    animated: b.animated !== false,
    assetId: b.assetId || null,
    kenburns: b.kenburns === true,
    blur: num(b.blur, 0, 0, 60),
    dim: num(b.dim, 0, 0, 0.9), // затемнение фона (0..0.9)
  };
}

export function normalizeAnim(a = {}) {
  return {
    in: oneOf(a.in, ANIMS, 'none'),
    out: oneOf(a.out, ANIMS, 'none'),
    duration: num(a.duration, 0.5, 0.05, 5),
  };
}

export function normalizeLayer(l = {}) {
  const type = oneOf(l.type, ['video', 'image', 'text', 'shape'], 'text');
  const base = {
    id: l.id || uid('lay'),
    type,
    name: str(l.name, type),
    x: num(l.x, 0, -2, 3),
    y: num(l.y, 0, -2, 3),
    w: num(l.w, 1, 0.01, 4),
    h: num(l.h, 1, 0.01, 4),
    start: num(l.start, 0, 0, 36000),
    duration: l.duration == null ? null : num(l.duration, 1, 0.05, 36000),
    opacity: num(l.opacity, 1, 0, 1),
    anim: normalizeAnim(l.anim),
  };
  if (type === 'video') {
    return {
      ...base,
      assetId: l.assetId || null,
      in: num(l.in, 0, 0, 360000),
      speed: num(l.speed, 1, 0.1, 8),
      volume: num(l.volume, 1, 0, 4),
      fit: oneOf(l.fit, FIT, 'contain'),
    };
  }
  if (type === 'image') {
    return {
      ...base,
      assetId: l.assetId || null,
      fit: oneOf(l.fit, FIT, 'contain'),
      kenburns: l.kenburns === true,
    };
  }
  if (type === 'shape') {
    return { ...base, color: color(l.color, '#000000') };
  }
  // text
  return {
    ...base,
    text: str(l.text, 'Текст'),
    font: oneOf(l.font, FONTS, 'sans'),
    fontSize: num(l.fontSize, 0.07, 0.01, 0.5), // доля от высоты кадра
    color: color(l.color, '#ffffff'),
    bold: l.bold !== false,
    align: oneOf(l.align, ['left', 'center', 'right'], 'center'),
    valign: oneOf(l.valign, ['top', 'middle', 'bottom'], 'middle'),
    stroke: num(l.stroke, 0.06, 0, 0.5), // толщина обводки как доля от fontSize
    strokeColor: color(l.strokeColor, '#000000'),
    shadow: l.shadow !== false,
    bg: l.bg ? color(l.bg, null) : null, // цвет плашки под текстом или null
    bgOpacity: num(l.bgOpacity, 0.5, 0, 1),
  };
}

export function normalizeScene(s = {}) {
  return {
    id: s.id || uid('sc'),
    name: str(s.name, 'Сцена'),
    duration: num(s.duration, 5, 0.3, 3600),
    bg: normalizeBg(s.bg || {}),
    layers: (Array.isArray(s.layers) ? s.layers : []).map(normalizeLayer),
    // переход ИЗ этой сцены В следующую (у последней сцены игнорируется)
    transition: {
      type: oneOf(s.transition?.type, TRANSITIONS, 'fade'),
      duration: num(s.transition?.duration, 0.6, 0.05, 5),
    },
    effects: (Array.isArray(s.effects) ? s.effects : []).filter((e) => EFFECTS.includes(e)),
  };
}

export function normalizeAudio(a = {}) {
  return {
    id: a.id || uid('aud'),
    assetId: a.assetId || null,
    name: str(a.name, 'Аудио'),
    start: num(a.start, 0, 0, 36000),
    in: num(a.in, 0, 0, 36000),
    duration: a.duration == null ? null : num(a.duration, 1, 0.05, 36000), // null = до конца ролика
    volume: num(a.volume, 0.8, 0, 4),
    fadeIn: num(a.fadeIn, 0.5, 0, 30),
    fadeOut: num(a.fadeOut, 1.5, 0, 30),
    loop: a.loop !== false,
  };
}

export function normalizeProject(p = {}) {
  const asp = ASPECTS['16:9'];
  const scenes = (Array.isArray(p.scenes) ? p.scenes : []).map(normalizeScene);
  const cues = Array.isArray(p.subtitles?.cues) ? p.subtitles.cues : [];
  return {
    version: SCHEMA_VERSION,
    id: p.id || uid('prj'),
    name: str(p.name, 'Новый проект'),
    width: Math.round(num(p.width, asp.width, 160, 3840) / 2) * 2,
    height: Math.round(num(p.height, asp.height, 160, 3840) / 2) * 2,
    fps: Math.round(num(p.fps, 30, 10, 60)),
    createdAt: num(p.createdAt, Date.now()),
    updatedAt: num(p.updatedAt, Date.now()),
    assetIds: Array.isArray(p.assetIds) ? [...new Set(p.assetIds.filter(Boolean))] : [],
    scenes,
    audio: (Array.isArray(p.audio) ? p.audio : []).map(normalizeAudio),
    subtitles: {
      cues: cues
        .map((c) => ({ start: num(c.start, 0, 0), end: num(c.end, 1, 0), text: str(c.text) }))
        .filter((c) => c.text && c.end > c.start),
      style: {
        fontSize: num(p.subtitles?.style?.fontSize, 0.045, 0.01, 0.2),
        color: color(p.subtitles?.style?.color, '#ffffff'),
        y: num(p.subtitles?.style?.y, 0.88, 0, 1), // центр строки по вертикали (доля высоты)
        box: p.subtitles?.style?.box !== false,
      },
    },
    effects: (Array.isArray(p.effects) ? p.effects : []).filter((e) => EFFECTS.includes(e)),
  };
}

export function emptyProject(name = 'Новый проект', aspect = '16:9') {
  const a = ASPECTS[aspect] || ASPECTS['16:9'];
  return normalizeProject({ name, width: a.width, height: a.height });
}

// Эффективная длительность сцены с учётом перехода: переход «съедает» перекрытие.
export function transitionOverlap(scene, nextScene) {
  if (!nextScene) return 0;
  const t = scene.transition;
  if (!t || t.type === 'none') return 0;
  const maxOverlap = Math.min(scene.duration, nextScene.duration) * 0.9;
  return Math.min(t.duration, maxOverlap);
}

// Стартовое время каждой сцены на общей шкале времени (с учётом перекрытий переходов).
export function sceneStarts(project) {
  const starts = [];
  let t = 0;
  project.scenes.forEach((s, i) => {
    starts.push(t);
    t += s.duration - transitionOverlap(s, project.scenes[i + 1]);
  });
  return starts;
}

export function totalDuration(project) {
  if (!project.scenes.length) return 0;
  const starts = sceneStarts(project);
  const last = project.scenes.length - 1;
  return starts[last] + project.scenes[last].duration;
}

export function layerDuration(layer, scene) {
  const max = Math.max(0.05, scene.duration - layer.start);
  return layer.duration == null ? max : Math.min(layer.duration, max);
}

// Возвращает прогресс анимации появления/исчезновения слоя в момент t (секунды от начала СЦЕНЫ).
// Результат: { alpha: 0..1, dx: -1..1 (доля ширины), dy: -1..1 (доля высоты), scale: 0..2 }
// Именно эти формулы реализует и canvas-предпросмотр, и ffmpeg-рендер.
export function layerAnimState(layer, scene, t) {
  const dur = layerDuration(layer, scene);
  const lt = t - layer.start;
  const d = Math.min(layer.anim.duration, dur / 2);
  let alpha = 1, dx = 0, dy = 0, scale = 1;
  const apply = (kind, p, dir) => {
    // p: 0 → в начале анимации (скрыт), 1 → полностью показан
    const e = 1 - Math.pow(1 - Math.min(1, Math.max(0, p)), 3); // easeOutCubic
    switch (kind) {
      case 'fade': alpha *= e; break;
      case 'slideUp': alpha *= e; dy += dir * (1 - e) * 0.12; break;
      case 'slideDown': alpha *= e; dy -= dir * (1 - e) * 0.12; break;
      case 'slideLeft': alpha *= e; dx += dir * (1 - e) * 0.12; break;
      case 'slideRight': alpha *= e; dx -= dir * (1 - e) * 0.12; break;
      case 'pop': alpha *= e; scale *= 0.6 + 0.4 * e; break;
      case 'zoom': alpha *= e; scale *= 1.4 - 0.4 * e; break;
      default: break;
    }
  };
  if (layer.anim.in !== 'none' && d > 0 && lt < d) apply(layer.anim.in, lt / d, 1);
  if (layer.anim.out !== 'none' && d > 0 && lt > dur - d) apply(layer.anim.out, (dur - lt) / d, -1);
  return { alpha: alpha * layer.opacity, dx, dy, scale };
}

export const FONT_LABELS = {
  sans: 'Обычный', serif: 'С засечками', mono: 'Моноширинный', display: 'Жирный заголовочный',
};
