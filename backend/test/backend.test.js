import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Изолированные данные и мок-серверы до импорта приложения
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
process.env.DATA_DIR = tmp;

// ---- мок Anthropic / OpenAI: сначала tool call add_scene, затем финальный текст ----
let claudeCalls = 0, openaiCalls = 0, lastClaudeBody = null;
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const j = body ? JSON.parse(body) : {};
    const send = (o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/v1/models') && req.headers['x-api-key']) return send({ data: [{ id: 'claude-test', display_name: 'Claude Test' }] });
    if (req.url === '/v1/messages') {
      if (req.headers['x-api-key'] !== 'sk-ant-test-key-12345') return send({ error: { message: 'bad key' } }, 401);
      if (!j.tools) return send({ content: [{ type: 'text', text: 'ок' }] });
      lastClaudeBody = j; claudeCalls++;
      const last = j.messages[j.messages.length - 1];
      if (last.role === 'user' && typeof last.content === 'string') {
        const assetId = /- (a_[\w-]+) — «Видео пример/.exec(j.system)?.[1];
        return send({ content: [{ type: 'text', text: 'Делаю' }, { type: 'tool_use', id: 'tu1', name: 'add_scene', input: { scene: { name: 'Тест', duration: 3, bg: { theme: 'cyber' }, layers: [{ type: 'text', text: 'Привет', x: 0.1, y: 0.4, w: 0.8, h: 0.2, anim: { in: 'pop' } }, { type: 'video', assetId, x: 0, y: 0, w: 0.3, h: 0.3 }] } } }] });
      }
      return send({ content: [{ type: 'text', text: 'Готово: добавил сцену «Тест».' }] });
    }
    if (req.url === '/v1/chat/completions') {
      if (req.headers.authorization !== 'Bearer sk-openai-test-12345') return send({ error: { message: 'bad key' } }, 401);
      if (!j.tools) return send({ choices: [{ message: { role: 'assistant', content: 'ок' } }] });
      openaiCalls++;
      const last = j.messages[j.messages.length - 1];
      if (last.role === 'user') return send({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'add_scene', arguments: JSON.stringify({ scene: { name: 'OpenAI сцена', duration: 2 } }) } }] } }] });
      return send({ choices: [{ message: { role: 'assistant', content: 'Сделано.' } }] });
    }
    send({ error: { message: 'nope' } }, 404);
  });
});
await new Promise((r) => mock.listen(0, r));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${mock.address().port}`;
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${mock.address().port}`;

const { createApp } = await import('../src/server.js');
const { wrapText, effectFilters, animExprs } = await import('../src/render.js');
const { normalizeProject, totalDuration, sceneStarts, layerAnimState } = await import('../../frontend/js/schema.js');

const app = createApp().listen(0);
await new Promise((r) => app.on('listening', r));
const base = `http://127.0.0.1:${app.address().port}`;
const api = async (p, body, method) => {
  const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const ff = (...a) => spawnSync('ffmpeg', ['-y', '-v', 'error', ...a]);
const sample = path.join(tmp, 'Видео пример.mp4');
ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=4', '-f', 'lavfi', '-i', 'sine=f=440:d=4', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', sample);
let assetId;

test.after(() => { app.close(); mock.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0); });

test('схема: длительность учитывает переходы', () => {
  const p = normalizeProject({ scenes: [{ duration: 5, transition: { type: 'fade', duration: 1 } }, { duration: 5 }] });
  assert.equal(totalDuration(p), 9);
  assert.deepEqual(sceneStarts(p), [0, 4]);
});

test('рендер: перенос текста и выражения анимации', () => {
  assert.ok(wrapText('очень длинный заголовок для проверки переноса', 300, 40).includes('\n'));
  const p = normalizeProject({ scenes: [{ duration: 4, layers: [{ type: 'text', text: 'x', anim: { in: 'slideUp', out: 'fade', duration: 0.5 } }] }] });
  const e = animExprs(p.scenes[0].layers[0], p.scenes[0]);
  assert.ok(e.hasAnim && e.dy !== '0');
  assert.ok(effectFilters(['vhs', 'glitch', 'grayscale'], 640, 360).length > 4);
  assert.equal(layerAnimState(p.scenes[0].layers[0], p.scenes[0], 0).alpha, 0);
});

test('health и загрузка файла с кириллицей', async () => {
  const h = await api('/api/health');
  assert.equal(h.json.ffmpeg, true);
  const fd = new FormData();
  fd.append('files', new Blob([fs.readFileSync(sample)], { type: 'video/mp4' }), 'Видео пример.mp4');
  fd.append('files', new Blob(['not media'], { type: 'text/plain' }), 'bad.txt');
  const r = await fetch(base + '/api/assets', { method: 'POST', body: fd });
  const j = await r.json();
  assert.equal(j.assets.length, 1);
  assert.equal(j.assets[0].name, 'Видео пример.mp4');
  assert.equal(j.errors.length, 1);
  assetId = j.assets[0].id;
  assert.ok(Math.abs(j.assets[0].duration - 4) < 0.3);
  for (let i = 0; i < 40; i++) { const a = await api(`/api/assets/${assetId}`); if (a.json.proxyStatus === 'ready') break; await new Promise((r2) => setTimeout(r2, 250)); }
  const f = await fetch(base + `/files/${assetId}.mp4`, { headers: { Range: 'bytes=0-99' } });
  assert.equal(f.status, 206);
});

test('музыка генерируется как аудио-ассет', async () => {
  const r = await api('/api/music', { style: 'retro', duration: 6 });
  assert.equal(r.json.kind, 'audio');
  assert.ok(r.json.duration > 5);
});

async function renderAndProbe(project, quality) {
  const { json } = await api('/api/render', { project, quality });
  let s;
  for (let i = 0; i < 240; i++) { s = (await api(`/api/jobs/${json.jobId}`)).json; if (['done', 'error'].includes(s.status)) break; await new Promise((r) => setTimeout(r, 250)); }
  assert.equal(s.status, 'done', s.error);
  const file = path.join(tmp, 'renders', `${json.jobId}.mp4`);
  const pr = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]).stdout);
  return { s, pr };
}

test('рендер: 2 сцены + переход + музыка + субтитры → валидный MP4', async () => {
  const mus = (await api('/api/assets')).json.assets.find((a) => a.kind === 'audio');
  const scene = (name, tr) => ({ name, duration: 3, bg: { theme: 'neon' }, transition: { type: tr, duration: 0.5 }, effects: ['vhs'], layers: [
    { type: 'text', text: name, x: 0.05, y: 0.05, w: 0.9, h: 0.15, anim: { in: 'slideDown', duration: 0.4 } },
    { type: 'video', assetId, x: 0.1, y: 0.25, w: 0.8, h: 0.6, in: 0.5, speed: 1.5, anim: { in: 'fade' } }] });
  const project = { width: 640, height: 360, fps: 30, scenes: [scene('Один', 'circleopen'), scene('Два', 'none')], audio: [{ assetId: mus.id, volume: 0.5 }], subtitles: { cues: [{ start: 0.5, end: 2, text: 'Субтитр' }] } };
  const { s, pr } = await renderAndProbe(project, 'preview');
  assert.ok(Math.abs(Number(pr.format.duration) - 5.5) < 0.3, `duration ${pr.format.duration}`);
  assert.deepEqual(pr.streams.map((x) => x.codec_name).sort(), ['aac', 'h264']);
  assert.equal(s.progress, 1);
});

test('рендер: удалённый ассет не роняет рендер', async () => {
  const project = { width: 320, height: 180, scenes: [{ duration: 1, layers: [{ type: 'video', assetId: 'a_missing', x: 0, y: 0, w: 1, h: 1 }] }] };
  await renderAndProbe(project, 'preview');
});

test('AI: Claude — агент по моку добавляет сцену в проект', async () => {
  const bad = await api('/api/ai/test', { provider: 'claude', model: 'claude-test', apiKey: 'wrong-key-123456' });
  assert.equal(bad.json.ok, false);
  const good = await api('/api/ai/test', { provider: 'claude', model: 'claude-test', apiKey: 'sk-ant-test-key-12345' });
  assert.equal(good.json.ok, true);
  const models = await api('/api/ai/models', { provider: 'claude', apiKey: 'sk-ant-test-key-12345' });
  assert.equal(models.json.models[0].id, 'claude-test');

  const { json } = await api('/api/ai/chat', { provider: 'claude', model: 'claude-test', apiKey: 'sk-ant-test-key-12345', project: { name: 'P' }, messages: [{ role: 'user', content: 'Сделай сцену @[Видео пример.mp4]' }], mentions: [assetId] });
  let st;
  for (let i = 0; i < 60; i++) { st = (await api(`/api/ai/chat/${json.chatId}?since=0`)).json; if (st.status !== 'running') break; await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(st.status, 'done', st.error);
  assert.match(st.reply, /Тест/);
  assert.equal(st.project.scenes.length, 1);
  assert.equal(st.project.scenes[0].layers.length, 2);
  assert.ok(st.project.assetIds.includes(assetId));
  assert.ok(st.events.some((e) => e.type === 'tool' && /сцену/.test(e.text)));
  assert.ok(lastClaudeBody.system.includes('Видео пример.mp4'), 'список файлов попадает в промпт');
  assert.ok(!JSON.stringify(st).includes('sk-ant-test'), 'ключ не утекает в ответ');
});

test('AI: OpenAI — function calling', async () => {
  const { json } = await api('/api/ai/chat', { provider: 'openai', model: 'gpt-test', apiKey: 'sk-openai-test-12345', project: {}, messages: [{ role: 'user', content: 'добавь сцену' }] });
  let st;
  for (let i = 0; i < 60; i++) { st = (await api(`/api/ai/chat/${json.chatId}`)).json; if (st.status !== 'running') break; await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(st.status, 'done', st.error);
  assert.equal(st.project.scenes[0].name, 'OpenAI сцена');
});

test('AI: без ключа — понятная ошибка 400', async () => {
  const r = await api('/api/ai/chat', { provider: 'claude', model: 'm', project: {}, messages: [{ role: 'user', content: 'привет' }] });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /ключ/i);
});

test('безопасность: path traversal и неверные id', async () => {
  assert.equal((await fetch(base + '/files/..%2F..%2Fetc%2Fpasswd')).status === 200, false);
  assert.equal((await api('/api/assets/..%2Fx', null, 'DELETE')).status, 404);
});
