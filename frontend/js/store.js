// creallcut — состояние: настройки, проект, undo/redo, автосохранение, недавние проекты.
import { normalizeProject, emptyProject, totalDuration } from './schema.js';
import { debounce } from './ui.js';

// ---------- localStorage (безопасно) ----------
const K = {
  settings: 'creallcut.settings.v1',
  recent: 'creallcut.recent.v1',
  last: 'creallcut.last.v1',
  proj: (id) => `creallcut.proj.${id}`,
  chat: (id) => `creallcut.chat.${id}`,
};
export const ls = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
export const chatKey = K.chat;

// ---------- события ----------
const L = new Map();
export function on(evt, fn) {
  if (!L.has(evt)) L.set(evt, new Set());
  L.get(evt).add(fn);
  return () => L.get(evt)?.delete(fn);
}
export function emit(evt, data) {
  for (const fn of [...(L.get(evt) || [])]) { try { fn(data); } catch (e) { console.error(e); } }
}

// ---------- состояние ----------
export const state = {
  project: null,
  sel: { kind: 'project', sceneId: null, layerId: null, audioId: null, cueIdx: -1 },
  time: 0,
  assets: new Map(),
  health: null,
  serverStatus: 'unknown', // unknown | ok | down | auth
  serverError: '',
};

// ---------- настройки ----------
const DEFAULTS = {
  serverUrl: '', token: '', provider: 'claude',
  claudeKey: '', openaiKey: '', claudeModel: '', openaiModel: '', language: 'ru',
};
export const settings = { ...DEFAULTS, ...(ls.get(K.settings, {}) || {}) };
export function setSettings(patch) {
  Object.assign(settings, patch);
  ls.set(K.settings, settings);
  emit('settings', settings);
}
export const aiKey = () => (settings.provider === 'openai' ? settings.openaiKey : settings.claudeKey);
export const aiModel = () => (settings.provider === 'openai' ? settings.openaiModel : settings.claudeModel);
export function serverHasKey() {
  const sk = state.health?.serverKeys || {};
  return settings.provider === 'openai' ? !!sk.openai : !!sk.anthropic;
}
export const aiConfigured = () => !!(aiKey() || serverHasKey());

// ---------- ассеты ----------
export function setAssets(list) {
  state.assets = new Map((list || []).map((a) => [a.id, a]));
  emit('assets');
}
export function mergeAssets(list) {
  for (const a of list || []) if (a?.id) state.assets.set(a.id, a);
  emit('assets');
}
export function removeAsset(id) { state.assets.delete(id); emit('assets'); }
export const getAsset = (id) => (id ? state.assets.get(id) || null : null);

// ---------- недавние проекты ----------
export function listRecent() { return (ls.get(K.recent, []) || []).filter((r) => r && r.id).sort((a, b) => b.updatedAt - a.updatedAt); }
function touchRecent(p) {
  const list = listRecent().filter((r) => r.id !== p.id);
  list.unshift({
    id: p.id, name: p.name, width: p.width, height: p.height, updatedAt: p.updatedAt,
    duration: totalDuration(p), scenes: p.scenes.length,
  });
  ls.set(K.recent, list.slice(0, 40));
}
export function removeRecent(id) {
  ls.set(K.recent, listRecent().filter((r) => r.id !== id));
  ls.del(K.proj(id)); ls.del(K.chat(id));
  if (ls.get(K.last) === id) ls.del(K.last);
}
export const lastProjectId = () => ls.get(K.last, null);

// ---------- сохранение ----------
let warnedSave = false;
function saveNow() {
  const p = state.project;
  if (!p) return;
  const ok = ls.set(K.proj(p.id), p);
  if (ok) { touchRecent(p); ls.set(K.last, p.id); } else if (!warnedSave) { warnedSave = true; emit('saveerror'); }
}
const saveDebounced = debounce(saveNow, 600);
export function flushSave() { saveDebounced.cancel(); saveNow(); }
window.addEventListener('pagehide', () => { if (state.project) flushSave(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && state.project) flushSave(); });

// ---------- проект + undo/redo ----------
const MAX_UNDO = 100;
let undoStack = [];
let redoStack = [];
let lastCo = null;

export function loadProject(id) {
  const raw = ls.get(K.proj(id));
  return raw ? normalizeProject(raw) : null;
}
export function openProject(p) {
  state.project = normalizeProject(p);
  undoStack = []; redoStack = []; lastCo = null;
  state.time = 0;
  state.sel = { kind: 'project', sceneId: null, layerId: null, audioId: null, cueIdx: -1 };
  if (state.project.scenes.length) { state.sel.kind = 'scene'; state.sel.sceneId = state.project.scenes[0].id; }
  saveNow();
  emit('project', { source: 'open', structural: true });
  emit('select');
  emit('history');
}
export function createProject(name, aspect) {
  const p = emptyProject((name || '').trim() || 'Новый проект', aspect);
  openProject(p);
  return state.project.id;
}
export function closeProject() {
  if (state.project) flushSave();
  state.project = null;
  undoStack = []; redoStack = [];
}

function validateSel() {
  const p = state.project; const s = state.sel;
  if (!p) return;
  const sc = p.scenes.find((x) => x.id === s.sceneId);
  if (!sc) { s.sceneId = p.scenes[0]?.id || null; if (s.kind === 'layer') s.kind = s.sceneId ? 'scene' : 'project'; s.layerId = null; }
  if (s.kind === 'layer' && !(sc?.layers.some((l) => l.id === s.layerId))) { s.kind = 'scene'; s.layerId = null; }
  if (s.kind === 'scene' && !s.sceneId) s.kind = 'project';
  if (s.kind === 'audio' && !p.audio.some((a) => a.id === s.audioId)) { s.kind = 'project'; s.audioId = null; }
  if (s.kind === 'cue' && !(s.cueIdx >= 0 && s.cueIdx < p.subtitles.cues.length)) { s.kind = 'project'; s.cueIdx = -1; }
}

function commit(next, { coalesce = null, source = 'ui' } = {}) {
  const p = state.project;
  const before = JSON.stringify(p);
  const same = JSON.stringify({ ...next, updatedAt: p.updatedAt }) === before;
  if (same) return false;
  const now = Date.now();
  if (coalesce && lastCo && lastCo.key === coalesce && now - lastCo.t < 1500) {
    lastCo.t = now;
  } else {
    undoStack.push(before);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    lastCo = coalesce ? { key: coalesce, t: now } : null;
  }
  redoStack = [];
  state.project = next;
  validateSel();
  saveDebounced();
  emit('project', { source });
  emit('history');
  return true;
}

// fn получает глубокую копию проекта и изменяет её in-place; возвращённое значение пробрасывается наружу
export function mutate(fn, opts = {}) {
  const p = state.project;
  if (!p) return undefined;
  const draft = JSON.parse(JSON.stringify(p));
  const ret = fn(draft);
  const next = normalizeProject({ ...draft, id: p.id, updatedAt: Date.now() });
  commit(next, opts);
  return ret;
}

// Применить проект целиком (например, ответ AI); предыдущее состояние уходит в undo
export function replaceProject(project, opts = {}) {
  const p = state.project;
  if (!p) return false;
  const next = normalizeProject({ ...project, id: p.id, createdAt: p.createdAt, updatedAt: Date.now() });
  lastCo = null;
  return commit(next, { source: 'ai', ...opts });
}

function restore(json) {
  const p = JSON.parse(json);
  state.project = normalizeProject(p);
  validateSel();
  saveDebounced();
  emit('project', { source: 'history', structural: true });
  emit('select');
  emit('history');
}
export function undo() {
  if (!undoStack.length) return false;
  redoStack.push(JSON.stringify(state.project));
  lastCo = null;
  restore(undoStack.pop());
  return true;
}
export function redo() {
  if (!redoStack.length) return false;
  undoStack.push(JSON.stringify(state.project));
  lastCo = null;
  restore(redoStack.pop());
  return true;
}
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;
export const undoDepth = () => undoStack.length;
export function breakCoalesce() { lastCo = null; }

// ---------- выбор ----------
export function select(patch) {
  state.sel = { kind: 'project', sceneId: state.sel.sceneId, layerId: null, audioId: null, cueIdx: -1, ...patch };
  validateSel();
  emit('select');
}
export const selectProject = () => select({ kind: 'project' });
export const selectScene = (sceneId) => select({ kind: 'scene', sceneId });
export const selectLayer = (sceneId, layerId) => select({ kind: 'layer', sceneId, layerId });
export const selectAudio = (audioId) => select({ kind: 'audio', audioId });
export const selectCue = (cueIdx) => select({ kind: 'cue', cueIdx });

export function setTime(t) { state.time = t; emit('time', t); }

export function setServerStatus(status, health = null, error = '') {
  state.serverStatus = status;
  if (health) state.health = health;
  state.serverError = error;
  emit('server');
}
