import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { config, dirs } from './config.js';
import { run, safeId, httpError, scrub } from './utils.js';
import { listAssets, loadAsset, publicAsset, deleteAsset, registerFile, fixName, detectKind } from './assets.js';
import { createJob, getJob, publicJob, cancelJob, cleanupOld } from './jobs.js';
import { renderProject } from './render.js';
import { generateMusicAsset } from './music.js';
import { transcribeAsset } from './transcribe.js';
import { listModels, testConnection, resolveKey } from './ai/providers.js';
import { startChat, getChat, publicChat, cancelChat } from './ai/agent.js';
import { generateImageAsset } from './ai/tools.js';
import { normalizeProject, totalDuration, uid } from '../../frontend/js/schema.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: config.corsOrigins.includes('*') ? true : config.corsOrigins, allowedHeaders: ['Content-Type', 'X-Access-Token'], exposedHeaders: ['Content-Length', 'Content-Range', 'Accept-Ranges'] }));
  app.use((req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); next(); });
  app.use(express.json({ limit: '8mb' }));

  // ---- авторизация (необязательная) ----
  const needAuth = (req) => config.accessToken && req.path !== '/api/health' && (req.path.startsWith('/api/') || /^\/(files|thumbs|proxy|renders)\//.test(req.path));
  app.use((req, res, next) => {
    if (!needAuth(req)) return next();
    const t = req.get('X-Access-Token') || req.query.token;
    if (t === config.accessToken) return next();
    res.status(401).json({ error: 'Неверный или отсутствующий токен доступа' });
  });

  const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  app.get('/api/health', ah(async (req, res) => {
    const r = await run(config.ffmpeg, ['-version']).catch(() => ({ code: 1 }));
    res.json({ ok: true, version: '1.0.0', ffmpeg: r.code === 0, authRequired: !!config.accessToken, serverKeys: { anthropic: !!config.anthropicKey, openai: !!config.openaiKey } });
  }));

  // ---- медиатека ----
  const upload = multer({
    storage: multer.diskStorage({
      destination: dirs.uploads,
      filename: (req, file, cb) => cb(null, `${uid('a')}${path.extname(fixName(file.originalname)).toLowerCase().replace(/[^.a-z0-9]/g, '')}`),
    }),
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 30 },
  });
  app.get('/api/assets', (req, res) => res.json({ assets: listAssets().map(publicAsset) }));
  app.post('/api/assets', upload.array('files', 30), ah(async (req, res) => {
    const out = [], errors = [];
    for (const f of req.files || []) {
      const name = fixName(f.originalname);
      try { out.push(publicAsset(await registerFile({ file: f.filename, name, mime: f.mimetype }))); } catch (e) { errors.push(e.message); }
    }
    if (!out.length && errors.length) throw httpError(400, errors.join('; '));
    res.json({ assets: out, errors });
  }));
  app.get('/api/assets/:id', (req, res) => { const m = loadAsset(req.params.id); if (!m) return res.status(404).json({ error: 'Файл не найден' }); res.json(publicAsset(m)); });
  app.delete('/api/assets/:id', (req, res) => { if (!safeId(req.params.id) || !deleteAsset(req.params.id)) return res.status(404).json({ error: 'Файл не найден' }); res.json({ ok: true }); });

  // ---- раздача медиа с Range ----
  const serve = (dir, opts = {}) => express.static(dir, { acceptRanges: true, fallthrough: false, index: false, maxAge: opts.maxAge || 0, setHeaders: (res, p) => { if (res.req.query.download) res.setHeader('Content-Disposition', `attachment; filename="creallcut-${path.basename(p)}"`); } });
  app.use('/files', serve(dirs.uploads));
  app.use('/thumbs', serve(dirs.thumbs, { maxAge: 86400e3 }));
  app.use('/proxy', serve(dirs.proxy));
  app.use('/renders', serve(dirs.renders));

  // ---- рендер ----
  app.post('/api/render', ah(async (req, res) => {
    const quality = req.body.quality === 'final' ? 'final' : 'preview';
    const project = normalizeProject(req.body.project || {});
    if (!project.scenes.length) throw httpError(400, 'В проекте нет сцен');
    const job = createJob({ quality, durationSec: totalDuration(project) }, async (j, progress) => {
      const r = await renderProject(project, quality, { jobId: j.id, signal: j.controller.signal, onProgress: progress });
      j.durationSec = r.durationSec;
      return r.url;
    });
    res.json({ jobId: job.id });
  }));
  app.get('/api/jobs/:id', (req, res) => { const j = getJob(req.params.id); if (!j) return res.status(404).json({ error: 'Задача не найдена' }); res.json(publicJob(j)); });
  app.post('/api/jobs/:id/cancel', (req, res) => { if (!cancelJob(req.params.id)) return res.status(404).json({ error: 'Задача не найдена' }); res.json({ ok: true }); });

  // ---- музыка, картинки, субтитры ----
  app.post('/api/music', ah(async (req, res) => res.json(publicAsset(await generateMusicAsset(req.body || {})))));
  app.post('/api/transcribe', ah(async (req, res) => {
    const cues = await transcribeAsset(req.body.assetId, { openaiKey: req.body.openaiKey, language: req.body.language });
    res.json({ cues });
  }));
  app.post('/api/ai/image', ah(async (req, res) => {
    const key = req.body.openaiKey || req.body.apiKey || config.openaiKey;
    if (!key) throw httpError(400, 'Нужен ключ OpenAI');
    if (!req.body.prompt) throw httpError(400, 'Опишите, какое изображение нужно');
    res.json(publicAsset(await generateImageAsset(String(req.body.prompt).slice(0, 1000), key, req.body.size)));
  }));

  // ---- AI ----
  const prov = (b) => (b.provider === 'openai' ? 'openai' : b.provider === 'claude' ? 'claude' : null);
  app.post('/api/ai/models', ah(async (req, res) => { const p = prov(req.body); if (!p) throw httpError(400, 'provider: claude или openai'); res.json(await listModels(p, resolveKey(p, req.body))); }));
  app.post('/api/ai/test', ah(async (req, res) => {
    const p = prov(req.body); if (!p) throw httpError(400, 'provider: claude или openai');
    if (!req.body.model) throw httpError(400, 'Выберите модель');
    try { res.json(await testConnection(p, req.body.model, resolveKey(p, req.body))); } catch (e) { res.json({ ok: false, message: e.message }); }
  }));
  app.post('/api/ai/chat', ah(async (req, res) => {
    const p = prov(req.body);
    const chat = startChat(req.body, resolveKey(p, req.body), req.body.openaiKey || config.openaiKey || (p === 'openai' ? req.body.apiKey : ''));
    res.json({ chatId: chat.id });
  }));
  app.get('/api/ai/chat/:id', (req, res) => { const c = getChat(req.params.id); if (!c) return res.status(404).json({ error: 'Чат не найден (сервер перезапускался?)' }); res.json(publicChat(c, Number(req.query.since) || 0)); });
  app.post('/api/ai/chat/:id/cancel', (req, res) => { if (!cancelChat(req.params.id)) return res.status(404).json({ error: 'Чат не найден' }); res.json({ ok: true }); });

  // ---- frontend ----
  if (fs.existsSync(config.frontendDir)) app.use(express.static(config.frontendDir));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Неизвестный метод API' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let status = err.status || 500, msg = err.message || 'Ошибка сервера';
    if (err.code === 'LIMIT_FILE_SIZE') { status = 413; msg = `Файл больше лимита ${config.maxUploadMb} МБ`; }
    if (err.code === 'ENOENT' || err.statusCode === 404) { status = 404; msg = 'Файл не найден'; }
    if (status >= 500) console.error('[error]', scrub(err.stack || msg));
    res.status(status).json({ error: scrub(msg) });
  });
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cleanupOld();
  setInterval(cleanupOld, 3600e3).unref();
  createApp().listen(config.port, '0.0.0.0', () => {
    console.log(`creallcut backend: http://0.0.0.0:${config.port}  (данные: ${config.dataDir})`);
    if (!config.accessToken) console.log('ВНИМАНИЕ: ACCESS_TOKEN не задан — API открыт всем, кто знает адрес. Для публичного сервера задайте токен.');
  });
}
