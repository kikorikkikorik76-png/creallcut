// Локальная медиатека: файлы хранятся на устройстве (IndexedDB), сервер не нужен.
import { uid } from '../schema.js';

const DB_NAME = 'creallcut-media';
const STORE = 'assets';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const rq = indexedDB.open(DB_NAME, 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore(STORE, { keyPath: 'id' });
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error || new Error('Не удалось открыть хранилище файлов'));
    });
  }
  return dbp;
}
const tx = async (mode, fn) => {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Хранилище переполнено'));
  });
};

const urlCache = new Map(); // id -> { url, thumb }
const blobCache = new Map(); // id -> Blob (для рендера и анализа)

function toPublic(rec) {
  let u = urlCache.get(rec.id);
  if (!u) {
    u = { url: URL.createObjectURL(rec.blob), thumb: rec.thumb ? URL.createObjectURL(rec.thumb) : null };
    urlCache.set(rec.id, u);
  }
  blobCache.set(rec.id, rec.blob);
  const m = rec.meta;
  return {
    id: m.id, name: m.name, kind: m.kind, url: u.url, thumbUrl: u.thumb, proxyUrl: null, proxyStatus: 'none',
    duration: m.duration, width: m.width, height: m.height, hasAudio: m.hasAudio, size: m.size, createdAt: m.createdAt,
  };
}

export async function listLocalAssets() {
  const all = await tx('readonly', (s) => s.getAll());
  return (all || []).map(toPublic).sort((a, b) => b.createdAt - a.createdAt);
}
export async function deleteLocalAsset(id) {
  await tx('readwrite', (s) => s.delete(id));
  const u = urlCache.get(id);
  if (u) { URL.revokeObjectURL(u.url); if (u.thumb) URL.revokeObjectURL(u.thumb); urlCache.delete(id); }
  blobCache.delete(id);
}
export async function getAssetBlob(id) {
  if (blobCache.has(id)) return blobCache.get(id);
  const rec = await tx('readonly', (s) => s.get(id));
  if (!rec) return null;
  toPublic(rec);
  return rec.blob;
}

// ---------- определение типа и метаданных ----------
const EXT = {
  video: ['mp4', 'mov', 'm4v', 'webm', 'mkv', '3gp', 'avi', 'ogv'],
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'weba'],
};
export function detectKind(file) {
  const t = file.type || '';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('audio/')) return 'audio';
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return Object.keys(EXT).find((k) => EXT[k].includes(ext)) || null;
}

function waitEvent(el, ok, bad = 'error', ms = 20000) {
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('timeout')), ms);
    el.addEventListener(ok, () => { clearTimeout(to); resolve(); }, { once: true });
    el.addEventListener(bad, () => { clearTimeout(to); reject(new Error('media error')); }, { once: true });
  });
}

async function probeVideo(blob) {
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.playsInline = true; v.src = url;
  try {
    await waitEvent(v, 'loadeddata');
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    const at = Math.min(1, duration / 4);
    if (at > 0.05) { v.currentTime = at; await waitEvent(v, 'seeked', 'error', 8000).catch(() => {}); }
    const w = v.videoWidth, h = v.videoHeight;
    const thumb = await canvasToBlob(v, w, h);
    return { duration, width: w, height: h, thumb };
  } finally { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); }
}
async function canvasToBlob(src, w, h) {
  const tw = 320; const th = Math.max(2, Math.round((h / w) * tw));
  const c = document.createElement('canvas'); c.width = tw; c.height = th;
  c.getContext('2d').drawImage(src, 0, 0, tw, th);
  return new Promise((res) => c.toBlob((b) => res(b), 'image/jpeg', 0.75));
}
async function probeImage(blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  try {
    img.src = url; await img.decode();
    return { duration: 0, width: img.naturalWidth, height: img.naturalHeight, thumb: await canvasToBlob(img, img.naturalWidth, img.naturalHeight) };
  } finally { URL.revokeObjectURL(url); }
}
async function probeAudio(blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('audio'); a.preload = 'metadata'; a.src = url;
  try { await waitEvent(a, 'loadedmetadata'); return { duration: Number.isFinite(a.duration) ? a.duration : 0, width: 0, height: 0, thumb: null }; } finally { a.removeAttribute('src'); a.load(); URL.revokeObjectURL(url); }
}

export async function importBlob(blob, name, kind) {
  const k = kind || detectKind({ name, type: blob.type });
  if (!k) throw new Error(`Формат файла «${name}» не поддерживается`);
  let info;
  try { info = await (k === 'video' ? probeVideo(blob) : k === 'image' ? probeImage(blob) : probeAudio(blob)); } catch {
    throw new Error(`Не удалось прочитать «${name}»: файл повреждён или формат не поддерживается этим браузером`);
  }
  const meta = {
    id: uid('a'), name, kind: k, size: blob.size, createdAt: Date.now(),
    duration: info.duration, width: info.width, height: info.height, hasAudio: k === 'video' || k === 'audio',
  };
  const rec = { id: meta.id, meta, blob, thumb: info.thumb || null };
  try { await tx('readwrite', (s) => s.put(rec)); } catch (e) {
    throw new Error('Не хватает места на устройстве для этого файла. Удалите ненужные материалы из медиатеки.');
  }
  navigator.storage?.persist?.().catch(() => {});
  return toPublic(rec);
}

export async function importFiles(files, onProgress) {
  const out = []; const errors = [];
  let i = 0;
  for (const f of files) {
    try { out.push(await importBlob(f, f.name)); } catch (e) { errors.push(e.message); }
    i += 1; onProgress?.(i / files.length, i, files.length);
  }
  if (!out.length && errors.length) throw new Error(errors.join('; '));
  return { assets: out, errors };
}

// ---------- аудио: декодирование и подготовка для Whisper ----------
const audioCache = new Map();
export async function decodeAssetAudio(id, ctxSampleRate = 48000) {
  const key = `${id}@${ctxSampleRate}`;
  if (audioCache.has(key)) return audioCache.get(key);
  const blob = await getAssetBlob(id);
  if (!blob) return null;
  let buf = null;
  try {
    const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx = new AC(2, ctxSampleRate, ctxSampleRate); // 1 с: нужен только для декодирования
    buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch { buf = null; } // нет звуковой дорожки или формат не декодируется
  audioCache.set(key, buf);
  if (audioCache.size > 8) audioCache.delete(audioCache.keys().next().value);
  return buf;
}

export function wavFromMono16k(samples) {
  const ab = new ArrayBuffer(44 + samples.length * 2); const dv = new DataView(ab);
  const wr = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  wr(0, 'RIFF'); dv.setUint32(4, 36 + samples.length * 2, true); wr(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, 16000, true);
  dv.setUint32(28, 32000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); wr(36, 'data'); dv.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), true);
  return new Blob([ab], { type: 'audio/wav' });
}

// Моно 16 кГц из AudioBuffer (для Whisper)
export async function toMono16k(buf) {
  const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new AC(1, Math.max(1, Math.ceil(buf.duration * 16000)), 16000);
  const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start();
  return (await ctx.startRendering()).getChannelData(0);
}
