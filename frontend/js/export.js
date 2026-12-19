// creallcut — экспорт на устройстве (preview/final): прогресс, скачивание и «поделиться». Сервер не нужен.
import { mediaUrl, ApiError } from './api.js';
import { exportVideo } from './local/exporter.js';
import { state } from './store.js';
import { h, icon, openModal, toast, toastError, sleep, clamp, mount, fmtClock } from './ui.js';
import { totalDuration } from './schema.js';

// Запускает экспорт на устройстве. Возвращает { cancel, promise } (promise → { url, durationSec } или бросает ошибку)
export function runRender(quality, onUpdate) {
  const ctrl = new AbortController();
  const promise = (async () => {
    const project = JSON.parse(JSON.stringify(state.project));
    return exportVideo(project, { quality, signal: ctrl.signal, onProgress: (p, stage) => onUpdate?.({ progress: p, stage, status: 'running' }) });
  })().catch((e) => { throw e instanceof ApiError ? e : new ApiError(e.message || String(e)); });
  return { promise, cancel() { ctrl.abort(); } };
}

const native = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

// В APK (Android WebView) скачивание blob: не работает — пишем файл во временную папку и открываем системное «Поделиться/Сохранить».
async function nativeSave(url, name, title) {
  const { Filesystem, Share } = window.Capacitor.Plugins;
  const blob = await (await fetch(url)).blob();
  const CH = 3 * 1024 * 1024; // кратно 3, чтобы base64 склеивался без швов
  await Filesystem.deleteFile({ path: name, directory: 'CACHE' }).catch(() => {});
  for (let off = 0, first = true; off < blob.size; off += CH, first = false) {
    const data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob.slice(off, off + CH)); });
    if (first) await Filesystem.writeFile({ path: name, data, directory: 'CACHE' }); else await Filesystem.appendFile({ path: name, data, directory: 'CACHE' });
  }
  const { uri } = await Filesystem.getUri({ path: name, directory: 'CACHE' });
  await Share.share({ title: title || name, url: uri, dialogTitle: 'Сохранить или отправить видео' });
}

export async function downloadFile(url, name) {
  if (native()) {
    try { await nativeSave(url, name); } catch (e) { if (!/cancel/i.test(String(e?.message))) toast('Не удалось сохранить видео: ' + (e?.message || e), { type: 'error' }); }
    return;
  }
  const a = h('a', { href: mediaUrl(url), download: name, rel: 'noopener', style: { display: 'none' } });
  document.body.append(a); a.click(); setTimeout(() => a.remove(), 500);
}

export async function shareFile(url, name, title) {
  if (native()) return downloadFile(url, name);
  try {
    const blob = await (await fetch(mediaUrl(url))).blob();
    const file = new File([blob], name, { type: blob.type || 'video/mp4' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title }); return; }
    toast('На этом устройстве нельзя поделиться файлом напрямую. Нажмите «Скачать MP4».');
  } catch (e) {
    if (e?.name !== 'AbortError') toast('Не удалось поделиться. Скачайте файл и отправьте вручную.', { type: 'error' });
  }
}

const safeName = (s) => (s || 'creallcut').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'creallcut';

export function showVideoModal(url, { title = 'Результат', name = 'creallcut.mp4', actions = true } = {}) {
  const video = h('video', { class: 'result-video', controls: true, playsinline: true, autoplay: true, src: mediaUrl(url) });
  const body = h('div', { class: 'col gap' }, video,
    actions ? h('div', { class: 'row gap wrap' },
      h('button', { class: 'btn primary grow', onclick: () => downloadFile(url, name) }, icon('download', 18), ' Скачать MP4'),
      (navigator.share || native()) ? h('button', { class: 'btn grow', onclick: () => shareFile(url, name, title) }, icon('share', 18), ' Поделиться') : null) : null);
  return openModal({ title, body, wide: true, onClose: () => { try { video.pause(); video.removeAttribute('src'); video.load(); } catch { /* ignore */ } } });
}

function guardProject() {
  const p = state.project;
  if (!p || !p.scenes.length) { toast('Сначала добавьте хотя бы одну сцену.', { type: 'error' }); return false; }
  return true;
}

// Общий UI рендера в модалке: прогресс → результат
function renderModal(quality, title) {
  const fill = h('div', { class: 'bar-fill' });
  const stage = h('div', { class: 'muted small center' }, 'Подготовка… Не сворачивайте приложение, пока идёт рендер.');
  const box = h('div', { class: 'col gap' }, h('div', { class: 'bar' }, fill), stage);
  let job = null; let finished = false;
  const m = openModal({ title, body: box, wide: true, closable: false, actions: [{ label: 'Отмена', kind: 'ghost', onClick: () => { job?.cancel(); } }] });
  job = runRender(quality, (j) => {
    fill.style.width = `${Math.round(clamp(j.progress || 0, 0, 1) * 100)}%`;
    stage.textContent = `${j.stage || 'Рендер…'} — ${Math.round(clamp(j.progress || 0, 0, 1) * 100)}%`;
  });
  job.promise.then((j) => {
    finished = true; m.close();
    const p = state.project;
    showVideoModal(j.url, { title: quality === 'final' ? 'Готовое видео' : 'Предпросмотр (480p)', name: `${safeName(p?.name)}${quality === 'final' ? '' : '_preview'}.mp4` });
    if (j.durationSec) toast(j.hasAudio === false && state.project?.audio?.length ? 'Готово, но звук не удалось закодировать на этом устройстве' : `Готово: ${fmtClock(j.durationSec)}`, { type: j.hasAudio === false && state.project?.audio?.length ? 'error' : 'ok' });
  }).catch((e) => {
    if (finished) return;
    m.close();
    if (!/отменён/i.test(e.message)) toastError(e, 'Рендер не удался:');
    else toast('Рендер отменён');
  });
}

export function openPreviewRender() {
  if (!guardProject()) return;
  renderModal('preview', 'Готовый результат (предпросмотр)');
}

export function openExport() {
  if (!guardProject()) return;
  const p = state.project;
  let quality = 'final';
  const info = h('div', { class: 'muted small' });
  const upd = () => {
    mount(info, quality === 'final'
      ? `Финальный MP4 (H.264 + AAC), ${p.width}×${p.height}, ${p.fps} fps, длительность ${fmtClock(totalDuration(p))}.`
      : 'Быстрый черновик 480p — чтобы оценить результат.');
  };
  const seg = h('div', { class: 'seg' });
  const drawSeg = () => mount(seg, [['final', 'Финал'], ['preview', 'Черновик 480p']].map(([v, l]) => h('button', { class: v === quality ? 'on' : '', onclick: () => { quality = v; drawSeg(); upd(); } }, l)));
  drawSeg(); upd();
  openModal({
    title: 'Экспорт видео',
    body: h('div', { class: 'col gap' }, h('div', { class: 'fld' }, h('div', { class: 'lbl' }, 'Качество'), seg), info,
      h('div', { class: 'muted small' }, 'Видео собирается прямо на вашем устройстве: не сворачивайте приложение и не блокируйте экран, пока идёт экспорт. Длинные ролики займут несколько минут.')),
    actions: [
      { label: 'Отмена', kind: 'ghost' },
      { label: 'Начать рендер', kind: 'primary', onClick: () => { setTimeout(() => renderModal(quality, quality === 'final' ? 'Экспорт видео' : 'Черновик'), 50); } },
    ],
  });
}
