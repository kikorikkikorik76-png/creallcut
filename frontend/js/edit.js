// creallcut — высокоуровневые операции редактирования проекта (поверх store.mutate).
import {
  uid, normalizeLayer, normalizeScene, normalizeAudio, normalizeBg, sceneStarts, totalDuration, layerDuration, BG_THEMES, ASPECTS,
} from './schema.js';
import { state, mutate, select, selectScene, selectLayer, selectAudio, selectCue } from './store.js';
import { clamp, r1 } from './ui.js';
import { player } from './preview.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const withAsset = (p, id) => { if (id && !p.assetIds.includes(id)) p.assetIds.push(id); };
const getScene = (p, id) => p.scenes.find((s) => s.id === id);

export function sceneIndexAt(t) {
  const p = state.project; const st = sceneStarts(p);
  for (let i = p.scenes.length - 1; i >= 0; i--) if (t >= st[i] - 1e-6) return i;
  return 0;
}
export function currentSceneId() {
  const p = state.project;
  if (!p?.scenes.length) return null;
  if (state.sel.sceneId && p.scenes.some((s) => s.id === state.sel.sceneId)) return state.sel.sceneId;
  return p.scenes[sceneIndexAt(state.time)].id;
}
export function seekToScene(id) {
  const p = state.project; const i = p.scenes.findIndex((s) => s.id === id);
  if (i >= 0) player.seek(sceneStarts(p)[i] + 0.001);
}
// локальное время плейхеда внутри сцены или 0
function localTime(p, sceneId) {
  const i = p.scenes.findIndex((s) => s.id === sceneId); const st = sceneStarts(p);
  const sc = p.scenes[i];
  if (!sc) return 0;
  const lt = state.time - st[i];
  return lt >= 0 && lt < sc.duration - 0.3 ? r1(lt) : 0;
}

// ---------- простые обновления ----------
const apply = (obj, patch) => (typeof patch === 'function' ? patch(obj) : Object.assign(obj, patch));
export function updateProject(patch, opts = {}) { mutate((p) => { apply(p, patch); }, opts); }
export function updateScene(id, patch, opts = {}) { mutate((p) => { const s = getScene(p, id); if (s) apply(s, patch); }, opts); }
export function updateLayer(sid, lid, patch, opts = {}) {
  mutate((p) => { const l = getScene(p, sid)?.layers.find((x) => x.id === lid); if (l) apply(l, patch); }, opts);
}
export function updateAudio(id, patch, opts = {}) { mutate((p) => { const a = p.audio.find((x) => x.id === id); if (a) apply(a, patch); }, opts); }
export function updateCue(idx, patch, opts = {}) {
  return mutate((p) => {
    const c = p.subtitles.cues[idx]; if (!c) return -1;
    apply(c, patch);
    p.subtitles.cues.sort((a, b) => a.start - b.start);
    return p.subtitles.cues.indexOf(c);
  }, opts);
}
export const getLayer = (sid, lid) => state.project?.scenes.find((s) => s.id === sid)?.layers.find((l) => l.id === lid) || null;
export const getScn = (id) => state.project?.scenes.find((s) => s.id === id) || null;

// ---------- сцены ----------
export function addScene(opts = {}) {
  let id = null;
  const cur = state.project.scenes.findIndex((s) => s.id === currentSceneId());
  const idx = opts.index ?? (cur >= 0 ? cur + 1 : state.project.scenes.length);
  mutate((p) => {
    const prev = p.scenes[Math.max(0, idx - 1)];
    const themeNames = Object.keys(BG_THEMES);
    const bg = opts.bg || (prev ? clone(prev.bg) : normalizeBg({ type: 'gradient', theme: themeNames[p.scenes.length % themeNames.length], animated: true }));
    const sc = normalizeScene({ name: opts.name || `Сцена ${p.scenes.length + 1}`, duration: opts.duration ?? 5, bg, layers: opts.layers || [] });
    id = sc.id;
    p.scenes.splice(idx, 0, sc);
    for (const l of sc.layers) withAsset(p, l.assetId);
  });
  selectScene(id);
  seekToScene(id);
  return id;
}
export function duplicateScene(id) {
  let nid = null;
  mutate((p) => {
    const i = p.scenes.findIndex((s) => s.id === id); if (i < 0) return;
    const c = clone(p.scenes[i]); c.id = uid('sc'); c.name = `${c.name} (копия)`;
    c.layers.forEach((l) => { l.id = uid('lay'); });
    nid = c.id; p.scenes.splice(i + 1, 0, c);
  });
  if (nid) { selectScene(nid); seekToScene(nid); }
  return nid;
}
export function deleteScene(id) {
  const i = state.project.scenes.findIndex((s) => s.id === id);
  mutate((p) => { p.scenes = p.scenes.filter((s) => s.id !== id); });
  const sc = state.project.scenes[Math.min(i, state.project.scenes.length - 1)];
  if (sc) selectScene(sc.id); else select({ kind: 'project', sceneId: null });
}
export function moveScene(id, dir) {
  mutate((p) => {
    const i = p.scenes.findIndex((s) => s.id === id); const j = i + dir;
    if (i < 0 || j < 0 || j >= p.scenes.length) return;
    [p.scenes[i], p.scenes[j]] = [p.scenes[j], p.scenes[i]];
  });
}
export function moveSceneTo(id, newIdx) {
  mutate((p) => {
    const i = p.scenes.findIndex((s) => s.id === id); if (i < 0) return;
    const [s] = p.scenes.splice(i, 1);
    p.scenes.splice(clamp(newIdx, 0, p.scenes.length), 0, s);
  });
}
export function splitSceneAtPlayhead() {
  const p0 = state.project;
  const i = sceneIndexAt(state.time); const sc0 = p0.scenes[i];
  if (!sc0) return false;
  const lt = r1(state.time - sceneStarts(p0)[i]);
  if (lt < 0.3 || lt > sc0.duration - 0.3) return false;
  let nid = null;
  mutate((p) => {
    const sc = p.scenes[i]; const B = clone(sc);
    B.id = uid('sc'); nid = B.id; B.name = `${sc.name} (2)`; B.duration = r1(sc.duration - lt);
    const A = sc; A.duration = lt; A.transition = { type: 'none', duration: 0.6 };
    const keepA = []; const keepB = [];
    for (const l of sc.layers) {
      const dur = layerDuration(l, { duration: sc.duration });
      const end = l.start + dur;
      if (end <= lt + 1e-6) { keepA.push(l); continue; }
      if (l.start >= lt - 1e-6) { const b = clone(l); b.id = uid('lay'); b.start = r1(l.start - lt); keepB.push(b); continue; }
      // пересекает точку разреза
      const a = clone(l); a.duration = r1(lt - l.start); if (a.anim) a.anim.out = 'none';
      const b = clone(l); b.id = uid('lay'); b.start = 0; b.duration = l.duration == null ? null : r1(end - lt);
      if (b.type === 'video') b.in = r1(l.in + (lt - l.start) * l.speed);
      if (b.anim) b.anim.in = 'none';
      keepA.push(a); keepB.push(b);
    }
    A.layers = keepA; B.layers = keepB;
    p.scenes.splice(i + 1, 0, B);
  });
  if (nid) { selectScene(nid); }
  return true;
}

// ---------- слои ----------
const LAYER_DEFAULTS = {
  text: { x: 0.1, y: 0.38, w: 0.8, h: 0.24, text: 'Новый текст', duration: null, name: 'Текст', anim: { in: 'fade', out: 'none', duration: 0.5 } },
  shape: { x: 0.25, y: 0.25, w: 0.5, h: 0.5, color: '#7c5cff', opacity: 0.85, duration: null, name: 'Фигура' },
  image: { x: 0, y: 0, w: 1, h: 1, fit: 'contain', duration: null },
  video: { x: 0, y: 0, w: 1, h: 1, fit: 'contain', duration: null },
};
export function addLayer(type, props = {}, { sceneId } = {}) {
  let sid = sceneId || currentSceneId();
  if (!sid) sid = addScene({ duration: 5 });
  let lid = null;
  mutate((p) => {
    const sc = getScene(p, sid); if (!sc) return;
    const l = normalizeLayer({ type, start: localTime(p, sid), ...LAYER_DEFAULTS[type], ...props });
    lid = l.id; sc.layers.push(l);
    if (l.start + (l.duration ?? 0) > sc.duration) sc.duration = r1(l.start + Math.max(0.5, l.duration ?? 1));
    withAsset(p, l.assetId);
  });
  if (lid) selectLayer(sid, lid);
  return { sceneId: sid, layerId: lid };
}

export function addAssetToProject(assetId) { mutate((p) => { withAsset(p, assetId); }); }
export function removeAssetFromProject(assetId) { mutate((p) => { p.assetIds = p.assetIds.filter((x) => x !== assetId); }); }

// where: 'scene' (новая сцена) | 'layer' (слой в текущую сцену) | 'bg' (фон текущей сцены)
export function addAssetAs(asset, where = 'layer') {
  if (asset.kind === 'audio') return addAudioFromAsset(asset);
  const aspect = state.project.width / state.project.height;
  const ar = asset.width && asset.height ? asset.width / asset.height : aspect;
  const fit = Math.abs(ar / aspect - 1) < 0.18 ? 'cover' : 'contain';
  const props = { type: asset.kind, assetId: asset.id, name: asset.name, fit };
  if (where === 'bg') {
    const sid = currentSceneId() || addScene({ duration: asset.kind === 'video' ? asset.duration || 5 : 5 });
    updateScene(sid, (s) => { s.bg = { ...s.bg, type: 'asset', assetId: asset.id, blur: 0, dim: 0.25 }; });
    mutate((p) => { withAsset(p, asset.id); });
    return { sceneId: sid };
  }
  if (where === 'scene') {
    const dur = asset.kind === 'video' ? clamp(asset.duration || 5, 0.5, 3600) : 4;
    const sid = addScene({ duration: r1(dur), name: asset.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Сцена' });
    return addLayer(asset.kind, { ...props, start: 0 }, { sceneId: sid });
  }
  const r = addLayer(asset.kind, props);
  return r;
}

export function duplicateLayer(sid, lid) {
  let nid = null;
  mutate((p) => {
    const sc = getScene(p, sid); const i = sc?.layers.findIndex((l) => l.id === lid);
    if (!sc || i < 0) return;
    const c = clone(sc.layers[i]); c.id = uid('lay'); c.name = `${c.name} (копия)`;
    c.x += 0.03; c.y += 0.03; nid = c.id; sc.layers.splice(i + 1, 0, c);
  });
  if (nid) selectLayer(sid, nid);
}
export function deleteLayer(sid, lid) {
  mutate((p) => { const sc = getScene(p, sid); if (sc) sc.layers = sc.layers.filter((l) => l.id !== lid); });
  selectScene(sid);
}
export function moveLayerZ(sid, lid, dir) {
  mutate((p) => {
    const sc = getScene(p, sid); if (!sc) return;
    const i = sc.layers.findIndex((l) => l.id === lid); const j = i + dir;
    if (i < 0 || j < 0 || j >= sc.layers.length) return;
    [sc.layers[i], sc.layers[j]] = [sc.layers[j], sc.layers[i]];
  });
}
export function splitLayerAtPlayhead(sid, lid) {
  const p0 = state.project; const si = p0.scenes.findIndex((s) => s.id === sid); const sc0 = p0.scenes[si];
  const l0 = sc0?.layers.find((l) => l.id === lid);
  if (!l0) return false;
  const lt = r1(state.time - sceneStarts(p0)[si]);
  const dur = layerDuration(l0, sc0); const end = l0.start + dur;
  if (lt <= l0.start + 0.1 || lt >= end - 0.1) return false;
  let nid = null;
  mutate((p) => {
    const sc = getScene(p, sid); const i = sc.layers.findIndex((l) => l.id === lid);
    const a = sc.layers[i]; const b = clone(a);
    b.id = uid('lay'); nid = b.id; b.name = a.name;
    a.duration = r1(lt - a.start); a.anim.out = 'none';
    b.start = lt; b.duration = a.duration == null ? null : r1(end - lt); b.anim.in = 'none';
    if (b.duration == null) b.duration = r1(end - lt);
    if (b.type === 'video') b.in = r1(a.in + (lt - a.start) * a.speed);
    sc.layers.splice(i + 1, 0, b);
  });
  if (nid) selectLayer(sid, nid);
  return true;
}

// ---------- аудио ----------
export function addAudioFromAsset(asset, { start = 0, duration = null } = {}) {
  let id = null;
  mutate((p) => {
    const a = normalizeAudio({ assetId: asset.id, name: asset.name.replace(/\.[^.]+$/, ''), start, duration, volume: 0.8, loop: true });
    id = a.id; p.audio.push(a); withAsset(p, asset.id);
  });
  selectAudio(id);
  return { audioId: id };
}
export function duplicateAudio(id) {
  let nid = null;
  mutate((p) => {
    const i = p.audio.findIndex((a) => a.id === id); if (i < 0) return;
    const c = clone(p.audio[i]); c.id = uid('aud'); c.name = `${c.name} (копия)`;
    c.start = r1(c.start + (c.duration ?? 2)); nid = c.id; p.audio.splice(i + 1, 0, c);
  });
  if (nid) selectAudio(nid);
}
export function deleteAudio(id) { mutate((p) => { p.audio = p.audio.filter((a) => a.id !== id); }); }
export function splitAudioAtPlayhead(id) {
  const p0 = state.project; const a0 = p0.audio.find((a) => a.id === id); if (!a0) return false;
  const total = totalDuration(p0); const dur = a0.duration ?? Math.max(0, total - a0.start);
  const t = r1(state.time);
  if (t <= a0.start + 0.2 || t >= a0.start + dur - 0.2) return false;
  let nid = null;
  mutate((p) => {
    const i = p.audio.findIndex((a) => a.id === id); const a = p.audio[i]; const b = clone(a);
    b.id = uid('aud'); nid = b.id; b.start = t; b.in = r1(a.in + (t - a.start)); b.duration = r1(a.start + dur - t);
    a.duration = r1(t - a.start); a.fadeOut = Math.min(a.fadeOut, 0.3); b.fadeIn = Math.min(b.fadeIn, 0.3);
    p.audio.splice(i + 1, 0, b);
  });
  if (nid) selectAudio(nid);
  return true;
}

// ---------- субтитры ----------
export function addCue(text = 'Новый субтитр') {
  const s = r1(state.time);
  const idx = mutate((p) => {
    const c = { start: s, end: r1(s + 2), text };
    p.subtitles.cues.push(c); p.subtitles.cues.sort((a, b) => a.start - b.start);
    return p.subtitles.cues.indexOf(c);
  });
  selectCue(idx);
  return idx;
}
export function duplicateCue(idx) {
  const n = mutate((p) => {
    const c = p.subtitles.cues[idx]; if (!c) return -1;
    const d = { ...c, start: c.end, end: r1(c.end + (c.end - c.start)) };
    p.subtitles.cues.push(d); p.subtitles.cues.sort((a, b) => a.start - b.start);
    return p.subtitles.cues.indexOf(d);
  });
  if (n >= 0) selectCue(n);
}
export function deleteCue(idx) { mutate((p) => { p.subtitles.cues.splice(idx, 1); }); }
export function splitCueAtPlayhead(idx) {
  const c0 = state.project.subtitles.cues[idx]; const t = r1(state.time);
  if (!c0 || t <= c0.start + 0.1 || t >= c0.end - 0.1) return false;
  const n = mutate((p) => {
    const c = p.subtitles.cues[idx]; const words = c.text.split(/\s+/);
    const k = Math.max(1, Math.min(words.length - 1, Math.round(words.length * ((t - c.start) / (c.end - c.start)))));
    const d = { start: t, end: c.end, text: words.slice(k).join(' ') || c.text };
    c.end = t; c.text = words.slice(0, k).join(' ') || c.text;
    p.subtitles.cues.push(d); p.subtitles.cues.sort((a, b) => a.start - b.start);
    return p.subtitles.cues.indexOf(d);
  });
  selectCue(n);
  return true;
}
// Перенос реплик из времени ассета на таймлайн проекта
export function mapCuesToTimeline(project, assetId, cues) {
  const starts = sceneStarts(project); const out = []; let used = false;
  project.scenes.forEach((sc, i) => sc.layers.forEach((L) => {
    if (L.type !== 'video' || L.assetId !== assetId) return;
    used = true;
    const ld = layerDuration(L, sc); const g0 = starts[i] + L.start; const a0 = L.in; const a1 = L.in + ld * L.speed;
    for (const c of cues) {
      const s = Math.max(c.start, a0); const e = Math.min(c.end, a1);
      if (e - s < 0.05) continue;
      out.push({ start: r1(g0 + (s - L.in) / L.speed), end: r1(g0 + (e - L.in) / L.speed), text: c.text });
    }
  }));
  const total = totalDuration(project);
  project.audio.forEach((a) => {
    if (a.assetId !== assetId) return;
    used = true;
    const dur = a.duration ?? Math.max(0, total - a.start);
    for (const c of cues) {
      const s = c.start - a.in + a.start; const e = c.end - a.in + a.start;
      if (e <= a.start || s >= a.start + dur) continue;
      out.push({ start: r1(Math.max(a.start, s)), end: r1(Math.min(a.start + dur, e)), text: c.text });
    }
  });
  if (!used) for (const c of cues) out.push({ start: r1(c.start), end: r1(c.end), text: c.text });
  out.sort((a, b) => a.start - b.start);
  return { cues: out, used };
}
export function setCues(cues, replace = true) {
  mutate((p) => {
    const list = replace ? [] : p.subtitles.cues;
    p.subtitles.cues = [...list, ...cues].sort((a, b) => a.start - b.start);
  });
}

// ---------- проект ----------
export function setAspect(aspect) {
  const a = ASPECTS[aspect]; if (!a) return;
  updateProject({ width: a.width, height: a.height });
}
export function aspectOf(p) {
  const r = p.width / p.height;
  let best = '16:9'; let bd = 9;
  for (const [k, v] of Object.entries(ASPECTS)) { const d = Math.abs(v.width / v.height - r); if (d < bd) { bd = d; best = k; } }
  return bd < 0.03 ? best : `${p.width}×${p.height}`;
}
export function projectAssetIds(p) {
  const ids = new Set(p.assetIds);
  for (const s of p.scenes) { if (s.bg.assetId) ids.add(s.bg.assetId); for (const l of s.layers) if (l.assetId) ids.add(l.assetId); }
  for (const a of p.audio) if (a.assetId) ids.add(a.assetId);
  return [...ids];
}
export function assetUsage(p, assetId) {
  let n = 0;
  for (const s of p.scenes) { if (s.bg.assetId === assetId) n++; for (const l of s.layers) if (l.assetId === assetId) n++; }
  for (const a of p.audio) if (a.assetId === assetId) n++;
  return n;
}
