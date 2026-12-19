// creallcut — таймлайн: сцены, дорожки слоёв, музыка, субтитры; touch-перетаскивание, зум, split/дубль/удаление.
import { sceneStarts, totalDuration, layerDuration } from './schema.js';
import { state, on, selectScene, selectLayer, selectAudio, selectCue, selectProject, getAsset } from './store.js';
import { h, icon, clamp, r1, fmtClock, mount, toast } from './ui.js';
import { player } from './preview.js';
import * as E from './edit.js';
import { openAddSheet } from './inspector.js';

let pps = 56; // пикселей на секунду
const MIN_PPS = 8; const MAX_PPS = 400;
const LAYER_ICON = { video: 'video', image: 'image', text: 'text', shape: 'shape' };

export function mountTimeline(root) {
  const scroll = h('div', { class: 'tl-scroll' });
  const content = h('div', { class: 'tl-content' });
  const playhead = h('div', { class: 'tl-playhead' }, h('div', { class: 'tl-ph-knob' }));
  scroll.append(content);
  const bar = h('div', { class: 'tl-bar' });
  root.append(bar, scroll);

  const btn = (ic, label, fn) => h('button', { class: 'ibtn', 'aria-label': label, title: label, onclick: fn }, icon(ic, 20));
  const act = (kind) => {
    const s = state.sel; const p = state.project;
    if (kind === 'split') {
      let ok = false;
      if (s.kind === 'layer') ok = E.splitLayerAtPlayhead(s.sceneId, s.layerId);
      else if (s.kind === 'audio') ok = E.splitAudioAtPlayhead(s.audioId);
      else if (s.kind === 'cue') ok = E.splitCueAtPlayhead(s.cueIdx);
      else ok = E.splitSceneAtPlayhead();
      if (!ok) toast('Поставьте маркер внутрь выбранного элемента, чтобы разрезать.');
    } else if (kind === 'dup') {
      if (s.kind === 'layer') E.duplicateLayer(s.sceneId, s.layerId);
      else if (s.kind === 'audio') E.duplicateAudio(s.audioId);
      else if (s.kind === 'cue') E.duplicateCue(s.cueIdx);
      else if (s.kind === 'scene') E.duplicateScene(s.sceneId);
    } else if (kind === 'del') {
      if (s.kind === 'layer') E.deleteLayer(s.sceneId, s.layerId);
      else if (s.kind === 'audio') E.deleteAudio(s.audioId);
      else if (s.kind === 'cue') E.deleteCue(s.cueIdx);
      else if (s.kind === 'scene') E.deleteScene(s.sceneId);
      else return;
      toast('Удалено', { action: { label: 'Отменить', fn: () => import('./store.js').then((m) => m.undo()) } });
    } else if (kind === 'left' || kind === 'right') {
      if (s.kind === 'scene') E.moveScene(s.sceneId, kind === 'left' ? -1 : 1);
      else if (s.kind === 'layer') E.moveLayerZ(s.sceneId, s.layerId, kind === 'left' ? -1 : 1);
    }
    void p;
  };
  const zoom = (k) => { const c = scroll.scrollLeft + scroll.clientWidth / 2; const t = c / pps; pps = clamp(pps * k, MIN_PPS, MAX_PPS); render(); scroll.scrollLeft = t * pps - scroll.clientWidth / 2; };
  const fitZoom = () => { const d = Math.max(1, totalDuration(state.project)); pps = clamp((scroll.clientWidth - 40) / d, MIN_PPS, MAX_PPS); render(); scroll.scrollLeft = 0; };
  mount(bar,
    h('button', { class: 'btn primary tl-add', onclick: () => openAddSheet() }, icon('plus', 18), h('span', { class: 'tl-add-t' }, ' Добавить')),
    btn('scissors', 'Разрезать на маркере', () => act('split')),
    btn('copy', 'Дублировать', () => act('dup')),
    btn('trash', 'Удалить', () => act('del')),
    btn('left', 'Сдвинуть влево / слой ниже', () => act('left')),
    btn('right', 'Сдвинуть вправо / слой выше', () => act('right')),
    h('span', { class: 'grow' }),
    btn('zoomout', 'Уменьшить масштаб', () => zoom(0.7)),
    btn('zoomin', 'Увеличить масштаб', () => zoom(1.4)),
    btn('fit', 'Вписать по ширине', fitZoom));

  // ----- жесты -----
  // Невыбранные элементы: тап = выбрать, горизонтальный жест скроллит. Выбранные: перетаскивание (touch-action:none).
  function gesture(el, { selected, onTap, onStart, onMove, onEnd, immediate = false }) {
    let id = null; let x0 = 0; let moved = false; let active = false;
    el.addEventListener('pointerdown', (e) => {
      if (e.button != null && e.button > 0) return;
      id = e.pointerId; x0 = e.clientX; moved = false; active = selected || immediate;
      if (active) { el.setPointerCapture(id); e.stopPropagation(); onStart?.(e); }
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id || !active) return;
      const dx = e.clientX - x0;
      if (!moved && Math.abs(dx) < 4) return;
      moved = true; e.preventDefault();
      onMove?.(dx / pps, e);
    });
    const end = (e, cancel) => {
      if (e.pointerId !== id) return;
      id = null;
      if (active && moved && !cancel) onEnd?.();
      else if (active && moved && cancel) render();
      else if (!moved && !cancel && !immediate) onTap?.(e);
      active = false;
    };
    el.addEventListener('pointerup', (e) => end(e, false));
    el.addEventListener('pointercancel', (e) => end(e, true));
  }
  const snap = (v) => Math.round(v * 10) / 10;

  function mkBar({ cls, left, width, label, ic, selected, color }) {
    const el = h('div', { class: `tl-item ${cls}${selected ? ' sel' : ''}`, style: { left: `${left * pps}px`, width: `${Math.max(width * pps, 14)}px` } },
      h('div', { class: 'tl-handle l' }), h('div', { class: 'tl-label' }, ic ? icon(ic, 14) : null, h('span', {}, label)), h('div', { class: 'tl-handle r' }));
    if (color) el.style.setProperty('--c', color);
    if (selected) el.classList.add('drag');
    return el;
  }
  const setPos = (el, left, width) => { el.style.left = `${left * pps}px`; el.style.width = `${Math.max(width * pps, 14)}px`; };

  // Обобщённая привязка move/resize для элементов с start/dur в глобальном времени
  function bindItem(el, { start, dur, selected, onSelect, commit, minDur = 0.1, maxEnd = Infinity }) {
    gesture(el, { selected, onTap: onSelect });
    let ref = null;
    const pos = (s, d) => setPos(el, s, d);
    gesture(el, {
      selected,
      onStart: () => { ref = { s: start, d: dur }; },
      onMove: (dt) => { const s = clamp(snap(ref.s + dt), 0, maxEnd - ref.d); pos(s, ref.d); ref.cs = s; },
      onEnd: () => { if (ref.cs != null) commit({ start: ref.cs, dur: ref.d, kind: 'move' }); },
    });
    const hl = el.querySelector('.tl-handle.l'); const hr = el.querySelector('.tl-handle.r');
    gesture(hl, {
      immediate: true,
      onStart: () => { ref = { s: start, d: dur }; ref.cs = start; ref.cd = dur; },
      onMove: (dt) => { const end = ref.s + ref.d; const s = clamp(snap(ref.s + dt), 0, end - minDur); ref.cs = s; ref.cd = end - s; pos(s, end - s); },
      onEnd: () => commit({ start: ref.cs, dur: ref.cd, kind: 'left', delta: ref.cs - ref.s }),
    });
    gesture(hr, {
      immediate: true,
      onStart: () => { ref = { s: start, d: dur }; ref.cd = dur; },
      onMove: (dt) => { const d = clamp(snap(ref.d + dt), minDur, maxEnd - ref.s); ref.cd = d; pos(ref.s, d); },
      onEnd: () => commit({ start: ref.s, dur: ref.cd, kind: 'right' }),
    });
  }

  function group(title) { return h('div', { class: 'tl-group' }, h('span', {}, title)); }

  function render() {
    const p = state.project; if (!p) return;
    const starts = sceneStarts(p); const total = Math.max(totalDuration(p), 1);
    const width = Math.max(total * pps + 140, scroll.clientWidth);
    content.style.width = `${width}px`;
    const sel = state.sel;
    const rows = [];

    // линейка
    const ruler = h('div', { class: 'tl-ruler' });
    const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    const step = steps.find((s) => s * pps >= 56) || 600;
    for (let t = 0; t <= width / pps; t += step) ruler.append(h('div', { class: 'tl-tick', style: { left: `${t * pps}px` } }, h('span', {}, fmtClock(t))));
    const seekFrom = (e) => { const r = content.getBoundingClientRect(); player.seek(clamp((e.clientX - r.left) / pps, 0, total)); };
    let dragSeek = false;
    ruler.addEventListener('pointerdown', (e) => { dragSeek = true; ruler.setPointerCapture(e.pointerId); seekFrom(e); });
    ruler.addEventListener('pointermove', (e) => { if (dragSeek) seekFrom(e); });
    ruler.addEventListener('pointerup', () => { dragSeek = false; });
    ruler.addEventListener('pointercancel', () => { dragSeek = false; });
    rows.push(ruler);

    // сцены
    rows.push(group('Сцены'));
    const srow = h('div', { class: 'tl-row tl-scenes' });
    p.scenes.forEach((sc, i) => {
      const isSel = (sel.kind === 'scene' || sel.kind === 'layer') && sel.sceneId === sc.id;
      const el = mkBar({ cls: 'scene', left: starts[i], width: sc.duration, label: `${sc.name} · ${r1(sc.duration)}с`, ic: 'scene', selected: isSel && sel.kind === 'scene' });
      if (isSel && sel.kind === 'layer') el.classList.add('ctx');
      el.style.zIndex = String(i + 1);
      // перестановка (выбранная сцена) и длительность (правый хэндл)
      gesture(el, { selected: false, onTap: () => { selectScene(sc.id); player.seek(starts[i] + 0.001); } });
      let ref = null;
      gesture(el, {
        selected: isSel && sel.kind === 'scene',
        onStart: () => { ref = { dx: 0 }; el.style.zIndex = '99'; el.classList.add('lifted'); },
        onMove: (dt) => { ref.dx = dt; el.style.transform = `translateX(${dt * pps}px)`; },
        onEnd: () => {
          const center = starts[i] + sc.duration / 2 + ref.dx;
          let idx = 0; p.scenes.forEach((o, j) => { if (j !== i && starts[j] + o.duration / 2 < center) idx++; });
          E.moveSceneTo(sc.id, idx);
        },
      });
      const hr = el.querySelector('.tl-handle.r'); let rd = 0;
      gesture(hr, {
        immediate: true,
        onMove: (dt) => { rd = clamp(snap(sc.duration + dt), 0.3, 3600); setPos(el, starts[i], rd); },
        onEnd: () => E.updateScene(sc.id, { duration: rd }),
      });
      srow.append(el);
      const next = p.scenes[i + 1];
      if (next) {
        const ov = starts[i + 1] ? sc.duration - (starts[i + 1] - starts[i]) : 0;
        const tr = h('button', { class: 'tl-trans', title: `Переход: ${sc.transition.type}`, style: { left: `${(starts[i + 1] + Math.max(0, ov) / 2) * pps - 11}px` }, onclick: () => { selectScene(sc.id); window.dispatchEvent(new CustomEvent('creallcut:mode', { detail: 'scene' })); } }, sc.transition.type === 'none' ? '|' : '⇄');
        srow.append(tr);
      }
    });
    rows.push(srow);

    // слои выбранной сцены
    const sid = E.currentSceneId();
    const si = p.scenes.findIndex((s) => s.id === sid);
    if (si >= 0) {
      const sc = p.scenes[si];
      rows.push(group(`Слои — ${sc.name}`));
      if (!sc.layers.length) rows.push(h('div', { class: 'tl-hint' }, 'В сцене нет слоёв. Нажмите «Добавить».'));
      [...sc.layers].reverse().forEach((L) => {
        const ld = layerDuration(L, sc); const isSel = sel.kind === 'layer' && sel.layerId === L.id;
        const label = L.type === 'text' ? (L.text || 'Текст') : L.name;
        const el = mkBar({ cls: `layer t-${L.type}`, left: starts[si] + L.start, width: ld, label, ic: LAYER_ICON[L.type], selected: isSel });
        const g0 = starts[si];
        bindItem(el, {
          start: g0 + L.start, dur: ld, selected: isSel, minDur: 0.1, maxEnd: g0 + sc.duration,
          onSelect: () => { selectLayer(sc.id, L.id); },
          commit: ({ start, dur, kind, delta }) => E.updateLayer(sc.id, L.id, (l) => {
            if (kind === 'move') l.start = r1(start - g0);
            else if (kind === 'left') { l.start = r1(start - g0); l.duration = r1(dur); if (l.type === 'video') l.in = Math.max(0, r1(l.in + delta * l.speed)); } else l.duration = r1(dur);
          }),
        });
        el.style.top = '';
        const row = h('div', { class: 'tl-row' }, el);
        rows.push(row);
      });
    }

    // музыка
    rows.push(group('Музыка и звук'));
    if (!p.audio.length) rows.push(h('div', { class: 'tl-hint' }, 'Нет аудио-дорожек. «Добавить» → Музыка.'));
    p.audio.forEach((a) => {
      const dur = a.duration ?? Math.max(0.5, total - a.start); const isSel = sel.kind === 'audio' && sel.audioId === a.id;
      const el = mkBar({ cls: 'audio', left: a.start, width: dur, label: a.name || getAsset(a.assetId)?.name || 'Аудио', ic: 'music', selected: isSel });
      bindItem(el, {
        start: a.start, dur, selected: isSel, minDur: 0.2,
        onSelect: () => selectAudio(a.id),
        commit: ({ start, dur: d, kind, delta }) => E.updateAudio(a.id, (x) => {
          if (kind === 'move') x.start = r1(start);
          else if (kind === 'left') { x.start = r1(start); x.duration = r1(d); x.in = Math.max(0, r1(x.in + delta)); } else x.duration = r1(d);
        }),
      });
      rows.push(h('div', { class: 'tl-row' }, el));
    });

    // субтитры
    rows.push(group('Субтитры'));
    const cr = h('div', { class: 'tl-row' });
    p.subtitles.cues.forEach((c, i) => {
      const isSel = sel.kind === 'cue' && sel.cueIdx === i;
      const el = mkBar({ cls: 'cue', left: c.start, width: c.end - c.start, label: c.text, ic: null, selected: isSel });
      bindItem(el, {
        start: c.start, dur: c.end - c.start, selected: isSel, minDur: 0.2,
        onSelect: () => { selectCue(i); player.seek(c.start + 0.01); },
        commit: ({ start, dur: d }) => { const n = E.updateCue(i, { start: r1(start), end: r1(start + d) }); if (n >= 0) selectCue(n); },
      });
      cr.append(el);
    });
    if (!p.subtitles.cues.length) cr.append(h('div', { class: 'tl-hint' }, 'Нет субтитров. Вкладка «Правка» → Титры.'));
    rows.push(cr);

    mount(content, rows);
    content.append(playhead);
    updatePlayhead(player.time, false);
  }

  function updatePlayhead(t, follow) {
    playhead.style.transform = `translateX(${t * pps}px)`;
    if (follow) {
      const x = t * pps; const l = scroll.scrollLeft; const w = scroll.clientWidth;
      if (x > l + w - 60 || x < l) scroll.scrollLeft = Math.max(0, x - 60);
    }
  }

  let lastScene = -1;
  const unsubs = [
    on('project', render), on('select', render), on('assets', () => {}),
    player.subscribe((t, playing) => {
      updatePlayhead(t, playing);
      const p = state.project; if (!p || !p.scenes.length) return;
      const i = E.sceneIndexAt(t);
      if (i !== lastScene) {
        lastScene = i;
        const id = p.scenes[i].id;
        if ((state.sel.kind === 'scene' || state.sel.kind === 'layer') && state.sel.sceneId !== id) selectScene(id);
        else if (state.sel.kind === 'project') render();
      }
    }),
  ];
  const ro = new ResizeObserver(() => render());
  ro.observe(scroll);
  render();
  return () => { unsubs.forEach((u) => u()); ro.disconnect(); };
}
