import fs from 'node:fs';
import path from 'node:path';
import { dirs, config } from './config.js';
import { uid } from '../../frontend/js/schema.js';

const jobs = new Map();
const queue = [];
let running = false;

export function createJob(meta, worker) {
  const job = {
    id: uid('job'), status: 'queued', progress: 0, stage: 'В очереди', url: null, error: null,
    quality: meta.quality, durationSec: meta.durationSec || 0, createdAt: Date.now(),
    controller: new AbortController(),
  };
  jobs.set(job.id, job);
  queue.push({ job, worker });
  pump();
  return job;
}

async function pump() {
  if (running) return;
  const next = queue.shift();
  if (!next) return;
  running = true;
  const { job, worker } = next;
  if (job.status === 'canceled') { running = false; return pump(); }
  job.status = 'running'; job.stage = 'Подготовка';
  try {
    const url = await worker(job, (p, stage) => {
      job.progress = Math.max(0, Math.min(1, p));
      if (stage) job.stage = stage;
    });
    if (job.status !== 'canceled') { job.status = 'done'; job.progress = 1; job.stage = 'Готово'; job.url = url; }
  } catch (e) {
    if (job.status !== 'canceled') { job.status = 'error'; job.error = e.message || String(e); job.stage = 'Ошибка'; }
  } finally {
    running = false;
    pump();
  }
}

export const getJob = (id) => jobs.get(id);
export function publicJob(j) {
  const { controller, ...rest } = j;
  return rest;
}
export function cancelJob(id) {
  const j = jobs.get(id);
  if (!j) return false;
  if (j.status === 'queued' || j.status === 'running') {
    j.status = 'canceled'; j.stage = 'Отменено';
    j.controller.abort();
  }
  return true;
}

export function cleanupOld() {
  const limit = Date.now() - config.renderTtlHours * 3600e3;
  for (const dir of [dirs.renders, dirs.tmp]) {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      try {
        const st = fs.statSync(p);
        if (st.mtimeMs < limit) fs.rmSync(p, { recursive: true, force: true });
      } catch { /* ignore */ }
    }
  }
  for (const [id, j] of jobs) if (j.createdAt < limit) jobs.delete(id);
}
