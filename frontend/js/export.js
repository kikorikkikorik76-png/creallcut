// creallcut — серверный рендер (preview/final), прогресс, скачивание и «поделиться».
import { api, mediaUrl, ApiError } from './api.js';
import { state } from './store.js';
import { h, icon, openModal, toast, toastError, sleep, clamp, mount, fmtClock } from './ui.js';
import { totalDuration } from './schema.js';

// Запускает рендер и опрашивает job. Возвращает { cancel, promise } (promise → финальный job или бросает ошибку)
export function runRender(quality, onUpdate) {
  let jobId = null; let canceled = false;
  const promise = (async () => {
    const project = JSON.parse(JSON.stringify(state.project));
    const r = await api.render(project, quality);
    jobId = r.jobId;
    if (canceled) { try { await api.cancelJob(jobId); } catch { /* ignore */ } throw new ApiError('Рендер отменён.'); }
    let fails = 0;
    for (;;) {
      await sleep(1000);
      let job;
      try { job = await api.job(jobId); fails = 0; } catch (e) {
        if (canceled) throw new ApiError('Рендер отменён.');
        if (e.network && ++fails < 6) continue;
        throw e;
      }
      onUpdate?.(job);
      if (job.status === 'done') return job;
      if (job.status === 'error') throw new ApiError(job.error || 'Ошибка рендера на сервере.');
      if (job.status === 'canceled') throw new ApiError('Рендер отменён.');
    }
  })();
  return {
    promise,
    cancel() { canceled = true; if (jobId) api.cancelJob(jobId).catch(() => {}); },
  };
}

export function downloadFile(url, name) {
  const a = h('a', { href: mediaUrl(url, { download: true }), download: name, rel: 'noopener', style: { display: 'none' } });
  document.body.append(a); a.click(); setTimeout(() => a.remove(), 500);
}

export async function shareFile(url, name, title) {
  try {
    if (navigator.canShare && navigator.share) {
      try {
        const blob = await (await fetch(mediaUrl(url))).blob();
        const file = new File([blob], name, { type: blob.type || 'video/mp4' });
        if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title }); return; }
      } catch (e) { if (e?.name === 'AbortError') return; }
    }
    const link = mediaUrl(url, { token: false });
    if (navigator.share) { await navigator.share({ title, url: link }); return; }
    await navigator.clipboard.writeText(link);
    toast('Ссылка скопирована в буфер обмена');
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
      navigator.share ? h('button', { class: 'btn grow', onclick: () => shareFile(url, name, title) }, icon('share', 18), ' Поделиться') : null) : null);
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
  const stage = h('div', { class: 'muted small center' }, 'Отправляю проект на сервер…');
  const box = h('div', { class: 'col gap' }, h('div', { class: 'bar' }, fill), stage);
  let job = null; let finished = false;
  const m = openModal({ title, body: box, wide: true, closable: false, actions: [{ label: 'Отмена', kind: 'ghost', onClick: () => { job?.cancel(); } }] });
  job = runRender(quality, (j) => {
    fill.style.width = `${Math.round(clamp(j.progress || 0, 0, 1) * 100)}%`;
    stage.textContent = `${j.stage || (j.status === 'queued' ? 'В очереди…' : 'Рендер…')} — ${Math.round(clamp(j.progress || 0, 0, 1) * 100)}%`;
  });
  job.promise.then((j) => {
    finished = true; m.close();
    const p = state.project;
    showVideoModal(j.url, { title: quality === 'final' ? 'Готовое видео' : 'Предпросмотр от сервера', name: `${safeName(p?.name)}${quality === 'final' ? '' : '_preview'}.mp4` });
    if (j.durationSec) toast(`Готово: ${fmtClock(j.durationSec)}`, { type: 'ok' });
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
      h('div', { class: 'muted small' }, 'Рендер выполняется на вашем сервере. После окончания можно скачать MP4 или поделиться.')),
    actions: [
      { label: 'Отмена', kind: 'ghost' },
      { label: 'Начать рендер', kind: 'primary', onClick: () => { setTimeout(() => renderModal(quality, quality === 'final' ? 'Экспорт видео' : 'Черновик'), 50); } },
    ],
  });
}
