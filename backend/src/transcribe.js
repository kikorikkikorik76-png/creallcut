import fs from 'node:fs';
import path from 'node:path';
import { config, dirs } from './config.js';
import { run, scrub, httpError } from './utils.js';
import { loadAsset, assetFile } from './assets.js';

const CHUNK_SEC = 600; // 10 мин mp3 моно 16k ≈ 4.8 МБ — далеко от лимита Whisper (25 МБ)

export async function transcribeAsset(assetId, { openaiKey, language } = {}) {
  const key = openaiKey || config.openaiKey;
  if (!key) throw httpError(400, 'Для авто-субтитров нужен ключ OpenAI (Настройки → OpenAI-ключ для Whisper)');
  const m = loadAsset(assetId);
  if (!m) throw httpError(404, 'Файл не найден');
  if (!m.hasAudio && m.kind !== 'audio') throw httpError(400, 'В этом файле нет звуковой дорожки');
  const total = m.duration || 0;
  const cues = [];
  const chunks = Math.max(1, Math.ceil(total / CHUNK_SEC));
  for (let c = 0; c < chunks; c++) {
    const out = path.join(dirs.tmp, `w_${assetId}_${c}.mp3`);
    const r = await run(config.ffmpeg, ['-y', '-v', 'error', '-ss', String(c * CHUNK_SEC), '-t', String(CHUNK_SEC), '-i', assetFile(m), '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', out]);
    if (r.code !== 0 || !fs.existsSync(out)) throw httpError(500, 'Не удалось извлечь звук из файла');
    try {
      const form = new FormData();
      form.append('file', new Blob([fs.readFileSync(out)], { type: 'audio/mpeg' }), 'audio.mp3');
      form.append('model', 'whisper-1');
      form.append('response_format', 'verbose_json');
      if (language) form.append('language', language);
      const res = await fetch(`${config.openaiBase}/v1/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form });
      const text = await res.text();
      if (!res.ok) throw httpError(res.status === 401 ? 401 : 502, `OpenAI Whisper: ${scrub(text, [key]).slice(0, 300)}`);
      const j = JSON.parse(text);
      for (const s of j.segments || []) {
        const t = String(s.text || '').trim();
        if (t) cues.push({ start: +(s.start + c * CHUNK_SEC).toFixed(2), end: +(s.end + c * CHUNK_SEC).toFixed(2), text: t });
      }
    } finally { fs.rmSync(out, { force: true }); }
  }
  return cues;
}
