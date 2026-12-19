import fs from 'node:fs';
import path from 'node:path';
import { config, dirs } from './config.js';
import { run, safeId } from './utils.js';
import { uid } from '../../frontend/js/schema.js';

const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.3gp', '.ts', '.flv', '.wmv']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wma']);

const metaPath = (id) => path.join(dirs.meta, `${id}.json`);

export function fixName(name) {
  // multer отдаёт имя как latin1; восстанавливаем UTF-8 (кириллица).
  let n = String(name || 'file');
  try {
    const u = Buffer.from(n, 'latin1').toString('utf8');
    if (!u.includes('\uFFFD')) n = u;
  } catch { /* ignore */ }
  return n.replace(/[\u0000-\u001f\\/]/g, '_').slice(0, 200);
}

export function detectKind(name, mime = '') {
  const ext = path.extname(name).toLowerCase();
  if (VIDEO_EXT.has(ext) || mime.startsWith('video/')) return 'video';
  if (IMAGE_EXT.has(ext) || mime.startsWith('image/')) return 'image';
  if (AUDIO_EXT.has(ext) || mime.startsWith('audio/')) return 'audio';
  return null;
}

async function probe(file) {
  const r = await run(config.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  if (r.code !== 0) throw new Error('Не удалось прочитать файл (повреждён или неподдерживаемый формат)');
  const j = JSON.parse(r.stdout);
  const v = (j.streams || []).find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1) || (j.streams || []).find((s) => s.codec_type === 'video');
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  return {
    duration: Number(j.format?.duration) || Number(v?.duration) || Number(a?.duration) || 0,
    width: v?.width || 0, height: v?.height || 0,
    hasAudio: !!a, hasVideo: !!v,
    rotation: Number(v?.side_data_list?.find((d) => d.rotation != null)?.rotation || v?.tags?.rotate || 0),
  };
}

export function publicAsset(m) {
  return {
    id: m.id, name: m.name, kind: m.kind,
    url: `/files/${m.file}`,
    thumbUrl: m.thumb ? `/thumbs/${m.thumb}` : null,
    proxyUrl: m.proxyStatus === 'ready' && m.proxy ? `/proxy/${m.proxy}` : null,
    proxyStatus: m.proxyStatus || 'none',
    duration: m.duration, width: m.width, height: m.height, hasAudio: m.hasAudio,
    size: m.size, createdAt: m.createdAt,
  };
}

export function loadAsset(id) {
  if (!safeId(id)) return null;
  try { return JSON.parse(fs.readFileSync(metaPath(id), 'utf8')); } catch { return null; }
}
const saveAsset = (m) => fs.writeFileSync(metaPath(m.id), JSON.stringify(m));
export const assetFile = (m) => path.join(dirs.uploads, m.file);

export function listAssets() {
  return fs.readdirSync(dirs.meta).filter((f) => f.endsWith('.json'))
    .map((f) => { try { return JSON.parse(fs.readFileSync(path.join(dirs.meta, f), 'utf8')); } catch { return null; } })
    .filter(Boolean).sort((a, b) => b.createdAt - a.createdAt);
}

export function deleteAsset(id) {
  const m = loadAsset(id);
  if (!m) return false;
  for (const p of [path.join(dirs.uploads, m.file), m.thumb && path.join(dirs.thumbs, m.thumb), m.proxy && path.join(dirs.proxy, m.proxy), metaPath(id)]) {
    if (p) fs.rmSync(p, { force: true });
  }
  return true;
}

// Регистрирует уже лежащий в uploads файл (после multer или генерации музыки/картинки).
export async function registerFile({ file, name, kind, mime = '' }) {
  const full = path.join(dirs.uploads, file);
  const id = path.basename(file, path.extname(file));
  const k = kind || detectKind(name, mime);
  if (!k) { fs.rmSync(full, { force: true }); throw new Error(`Формат файла «${name}» не поддерживается`); }
  let info;
  try { info = await probe(full); } catch (e) { fs.rmSync(full, { force: true }); throw e; }
  if (k === 'video' && !info.hasVideo) { fs.rmSync(full, { force: true }); throw new Error(`«${name}» не содержит видео`); }
  const swap = Math.abs(info.rotation) === 90 || Math.abs(info.rotation) === 270;
  const m = {
    id, name, kind: k, file, size: fs.statSync(full).size, createdAt: Date.now(),
    duration: k === 'image' ? 0 : info.duration,
    width: swap ? info.height : info.width, height: swap ? info.width : info.height,
    hasAudio: info.hasAudio && k !== 'image', thumb: null, proxy: null, proxyStatus: 'none',
  };
  // Превью-кадр
  if (k !== 'audio') {
    const thumb = `${id}.jpg`;
    const ss = k === 'video' ? String(Math.min(1, Math.max(0, info.duration / 4))) : '0';
    const r = await run(config.ffmpeg, ['-y', '-v', 'error', '-ss', ss, '-i', full, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', path.join(dirs.thumbs, thumb)]);
    if (r.code === 0 && fs.existsSync(path.join(dirs.thumbs, thumb))) m.thumb = thumb;
  }
  if (k === 'video') m.proxyStatus = 'pending';
  saveAsset(m);
  if (k === 'video') makeProxy(m).catch(() => {});
  return m;
}

// Лёгкая копия для плавного предпросмотра на телефоне.
async function makeProxy(m) {
  const out = `${m.id}.mp4`;
  const args = ['-y', '-v', 'error', '-i', assetFile(m),
    '-vf', 'scale=-2:min(540\\,ih),fps=30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', path.join(dirs.proxy, out)];
  const r = await run(config.ffmpeg, args);
  const cur = loadAsset(m.id);
  if (!cur) { fs.rmSync(path.join(dirs.proxy, out), { force: true }); return; }
  if (r.code === 0) { cur.proxy = out; cur.proxyStatus = 'ready'; } else { cur.proxyStatus = 'error'; }
  saveAsset(cur);
}

export const newUploadName = (ext) => `${uid('a')}${ext}`;
