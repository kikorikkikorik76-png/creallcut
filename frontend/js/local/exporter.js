// Экспорт готового MP4 прямо на устройстве: кадры canvas → H.264 (WebCodecs) + звук → mp4-muxer.
import { Muxer, ArrayBufferTarget } from '../vendor/mp4-muxer.mjs';
import { Player } from '../preview.js';
import { getAsset } from '../store.js';
import { sceneStarts, totalDuration, layerDuration } from '../schema.js';
import { decodeAssetAudio } from './media.js';

const SR = 48000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

export const exportSupported = () => typeof window !== 'undefined' && 'VideoEncoder' in window && 'VideoFrame' in window;

async function pickVideoConfig(W, H, fps, bitrate) {
  const px = W * H;
  const tries = [
    { codec: 'avc1.' + (px > 2200000 ? '640033' : '640028'), mux: 'avc', extra: { avc: { format: 'avc' } } },
    { codec: 'avc1.4d0028', mux: 'avc', extra: { avc: { format: 'avc' } } },
    { codec: 'avc1.42001f', mux: 'avc', extra: { avc: { format: 'avc' } } },
    { codec: 'vp09.00.10.08', mux: 'vp9', extra: {} },
  ];
  for (const t of tries) {
    const cfg = { codec: t.codec, width: W, height: H, bitrate, framerate: fps, latencyMode: 'quality', ...t.extra };
    try { const r = await VideoEncoder.isConfigSupported(cfg); if (r.supported) return { cfg: r.config || cfg, mux: t.mux }; } catch { /* next */ }
  }
  return null;
}

// Микс всей звуковой части проекта в один стерео-буфер
async function mixAudio(P, total) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const off = new OAC(2, Math.max(1, Math.ceil(total * SR)), SR);
  const starts = sceneStarts(P);
  let any = false;
  for (let si = 0; si < P.scenes.length; si++) {
    const scene = P.scenes[si];
    for (const L of scene.layers) {
      if (L.type !== 'video' || L.volume <= 0) continue;
      const a = getAsset(L.assetId);
      if (!a || a.hasAudio === false) continue;
      const buf = await decodeAssetAudio(a.id, SR);
      if (!buf) continue;
      const ld = layerDuration(L, scene);
      const src = off.createBufferSource(); src.buffer = buf; src.playbackRate.value = L.speed;
      const g = off.createGain(); g.gain.value = Math.min(4, L.volume);
      src.connect(g).connect(off.destination);
      const when = starts[si] + L.start;
      const fade = Math.min(0.5, ld / 4);
      if (L.anim.in !== 'none') { g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(Math.min(4, L.volume), when + Math.min(L.anim.duration, fade)); }
      if (L.anim.out !== 'none') { g.gain.setValueAtTime(Math.min(4, L.volume), when + ld - Math.min(L.anim.duration, fade)); g.gain.linearRampToValueAtTime(0, when + ld); }
      src.start(when, Math.min(L.in, Math.max(0, buf.duration - 0.01)), ld * L.speed);
      any = true;
    }
  }
  for (const m of P.audio) {
    const a = getAsset(m.assetId);
    if (!a) continue;
    const buf = await decodeAssetAudio(a.id, SR);
    if (!buf || m.start >= total) continue;
    const dur = m.duration ?? Math.max(0.1, total - m.start);
    const src = off.createBufferSource(); src.buffer = buf;
    const g = off.createGain();
    src.connect(g).connect(off.destination);
    const fi = Math.min(m.fadeIn, dur / 2); const fo = Math.min(m.fadeOut, dur / 2);
    g.gain.setValueAtTime(fi > 0 ? 0 : m.volume, m.start);
    if (fi > 0) g.gain.linearRampToValueAtTime(m.volume, m.start + fi);
    if (fo > 0) { g.gain.setValueAtTime(m.volume, m.start + dur - fo); g.gain.linearRampToValueAtTime(0, m.start + dur); }
    const inPos = Math.min(m.in, Math.max(0, buf.duration - 0.1));
    if (m.loop) { src.loop = true; src.loopStart = inPos; src.loopEnd = buf.duration; src.start(m.start, inPos, dur); } else src.start(m.start, inPos, Math.min(dur, buf.duration - inPos));
    any = true;
  }
  if (!any) return null;
  const out = await off.startRendering();
  // защита от клиппинга
  let peak = 0;
  for (let c = 0; c < out.numberOfChannels; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; } }
  if (peak > 0.98) { const k = 0.98 / peak; for (let c = 0; c < out.numberOfChannels; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; } }
  return out;
}

async function pickAudioConfig() {
  for (const [codec, mux] of [['mp4a.40.2', 'aac'], ['opus', 'opus']]) {
    const cfg = { codec, sampleRate: SR, numberOfChannels: 2, bitrate: 192000 };
    try { const r = await AudioEncoder.isConfigSupported(cfg); if (r.supported) return { cfg: r.config || cfg, mux }; } catch { /* next */ }
  }
  return null;
}

/**
 * @returns {Promise<{blob: Blob, url: string, durationSec: number, hasAudio: boolean}>}
 */
export async function exportVideo(project, { quality = 'final', onProgress, signal } = {}) {
  if (!exportSupported()) throw new Error('Этот браузер не умеет собирать видео. Обновите Chrome/Android System WebView (нужна версия 94 и новее) или откройте приложение в Chrome.');
  const P = JSON.parse(JSON.stringify(project));
  const total = totalDuration(P);
  if (!P.scenes.length || total <= 0) throw new Error('В проекте нет сцен — нечего экспортировать');
  const preview = quality === 'preview';
  let W = P.width, H = P.height;
  if (preview) { const s = Math.min(1, 480 / Math.max(W, H)); W = even(W * s); H = even(H * s); }
  const fps = preview ? Math.min(P.fps, 24) : P.fps;
  const bitrate = Math.round(Math.min(40e6, Math.max(1.2e6, W * H * fps * (preview ? 0.07 : 0.11))));
  const check = () => { if (signal?.aborted) throw new Error('Рендер отменён.'); };

  const vc = await pickVideoConfig(W, H, fps, bitrate);
  if (!vc) throw new Error(`Устройство не поддерживает кодирование видео ${W}×${H}. Попробуйте формат поменьше (например, 16:9) или черновик 480p.`);
  const ac = (typeof AudioEncoder !== 'undefined') ? await pickAudioConfig() : null;

  onProgress?.(0, 'Подготовка звука…');
  const mixed = ac ? await mixAudio(P, total) : null;
  check();

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target, fastStart: 'in-memory', firstTimestampBehavior: 'offset',
    video: { codec: vc.mux, width: W, height: H, frameRate: fps },
    ...(mixed ? { audio: { codec: ac.mux, numberOfChannels: 2, sampleRate: SR } } : {}),
  });
  let encErr = null;
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => { encErr = e; } });
  venc.configure(vc.cfg);

  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const pl = new Player(); pl.attachOffscreen(canvas); pl.setProject(P);
  const wake = await navigator.wakeLock?.request?.('screen').catch(() => null);
  try {
    const n = Math.max(1, Math.round(total * fps));
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      check();
      if (encErr) throw new Error(`Ошибка кодирования видео: ${encErr.message}`);
      await pl.renderAt(Math.min(i / fps, total - 0.001));
      const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
      venc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      frame.close();
      while (venc.encodeQueueSize > 8) { await sleep(4); if (encErr) break; }
      if (i % 3 === 0 || i === n - 1) {
        const el = (performance.now() - t0) / 1000; const done = (i + 1) / n;
        const left = done > 0.03 ? Math.round(el / done - el) : 0;
        onProgress?.(0.95 * done, `Кадр ${i + 1} из ${n}${left ? ` · осталось ~${left >= 60 ? `${Math.floor(left / 60)} мин ${left % 60} с` : `${left} с`}` : ''}`);
        if (i % 12 === 0) await sleep(0); // отдать управление интерфейсу
      }
    }
    await venc.flush(); venc.close();
    if (encErr) throw new Error(`Ошибка кодирования видео: ${encErr.message}`);
    check();

    if (mixed) {
      onProgress?.(0.96, 'Кодирование звука…');
      const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: (e) => { encErr = e; } });
      aenc.configure(ac.cfg);
      const L = mixed.getChannelData(0); const R = mixed.numberOfChannels > 1 ? mixed.getChannelData(1) : L;
      const CH = 4800;
      for (let off = 0; off < L.length; off += CH) {
        const len = Math.min(CH, L.length - off);
        const data = new Float32Array(len * 2); data.set(L.subarray(off, off + len), 0); data.set(R.subarray(off, off + len), len);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: len, numberOfChannels: 2, timestamp: Math.round((off * 1e6) / SR), data });
        aenc.encode(ad); ad.close();
        while (aenc.encodeQueueSize > 16) await sleep(2);
      }
      await aenc.flush(); aenc.close();
      if (encErr) throw new Error(`Ошибка кодирования звука: ${encErr.message}`);
    }
    muxer.finalize();
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    onProgress?.(1, 'Готово');
    return { blob, url: URL.createObjectURL(blob), durationSec: total, hasAudio: !!mixed, width: W, height: H };
  } finally {
    try { venc.state !== 'closed' && venc.close(); } catch { /* ignore */ }
    pl.disposeOffscreen();
    try { wake?.release(); } catch { /* ignore */ }
  }
}
