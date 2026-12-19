// creallcut — чат с AI-монтажёром: @-упоминания, 📎, живой прогресс, отмена, undo правки.
import { api, chatBody, ensureModel } from './api.js';
import { state, on, ls, chatKey, aiConfigured, replaceProject, undo, canUndo, getAsset, setSettings } from './store.js';
import { h, icon, mount, toast, toastError, sleep, esc } from './ui.js';
import { uploadFlow } from './library.js';
import { pickFiles } from './ui.js';
import * as E from './edit.js';
import { runRender, showVideoModal } from './export.js';

const SUGGEST = ['Смонтируй динамичный ролик из моих видео', 'Добавь заголовок и субтитры', 'Сделай красивое интро с названием', 'Добавь музыку и плавные переходы'];

export function mountChat(root) {
  let messages = []; let pid = null;
  let running = false; let cancelFlag = false; let chatId = null;
  let live = null; // { events:[], cancelRequested }
  const mentionMap = new Map(); // имя → id
  let renderJobCtl = null;

  const list = h('div', { class: 'chat-list' });
  const hint = h('div', { class: 'chat-hint' });
  const input = h('textarea', { class: 'chat-input', rows: 1, placeholder: 'Опишите, что смонтировать… (@ — файл)', 'aria-label': 'Сообщение' });
  const mentionBox = h('div', { class: 'mention-box', hidden: true });
  const sendBtn = h('button', { class: 'ibtn send', 'aria-label': 'Отправить', onclick: () => (running ? cancel() : send()) }, icon('send', 22));
  const clipBtn = h('button', { class: 'ibtn', 'aria-label': 'Прикрепить файл', onclick: attach }, icon('clip'));
  const atBtn = h('button', { class: 'ibtn', 'aria-label': 'Упомянуть файл', onclick: () => { input.focus(); insertAtCursor('@'); updateMention(); } }, icon('at'));
  const undoBtn = h('button', { class: 'btn ghost sm', onclick: () => doUndo() }, icon('undo', 16), ' Отменить правку');
  root.append(h('div', { class: 'pane-head' }, h('h2', {}, 'AI-монтажёр'), h('button', { class: 'btn ghost sm', onclick: clearChat }, 'Очистить')), hint, list, mentionBox,
    h('div', { class: 'chat-bar' }, clipBtn, atBtn, input, sendBtn));

  // ---------- данные ----------
  function load() {
    pid = state.project?.id;
    messages = ls.get(chatKey(pid), []) || [];
    live = null; draw(); drawHint();
  }
  function save() { if (pid) ls.set(chatKey(pid), messages.slice(-60).map(({ role, content, error, ts, undoable, kind }) => ({ role, content, error, ts, undoable: undoable ? 1 : 0, kind }))); }
  function clearChat() { if (running) return; messages = []; save(); draw(); }

  function drawHint() {
    const sk = state.serverStatus;
    if (sk === 'down' || sk === 'unknown') mount(hint, h('div', { class: 'banner warn' }, icon('alert', 20), h('div', {}, h('b', {}, 'Сервер не подключён. '), 'Чат и рендер работают через сервер. Ручной монтаж доступен. ', h('a', { href: '#/settings' }, 'Открыть настройки'))));
    else if (!aiConfigured()) mount(hint, h('div', { class: 'banner info' }, icon('wand', 20), h('div', {}, h('b', {}, 'AI не настроен. '), 'Добавьте API-ключ Claude или OpenAI, чтобы монтажёр работал за вас. Ручной монтаж уже доступен. ', h('a', { href: '#/settings' }, 'Настроить AI'))));
    else mount(hint, '');
    input.disabled = !aiConfigured() || state.serverStatus === 'down';
    sendBtn.disabled = input.disabled && !running;
    input.placeholder = input.disabled ? 'AI недоступен' : 'Опишите, что смонтировать… (@ — файл)';
  }

  // ---------- отрисовка ----------
  function rich(text) {
    const frag = document.createDocumentFragment();
    String(text).split(/(@\[[^\]]+\])/g).forEach((part) => {
      if (/^@\[[^\]]+\]$/.test(part)) frag.append(h('span', { class: 'mention' }, part.slice(2, -1)));
      else frag.append(document.createTextNode(part));
    });
    return frag;
  }
  function draw() {
    const nodes = messages.map((m, i) => {
      const cls = `msg ${m.role}${m.error ? ' err' : ''}`;
      const el = h('div', { class: cls }, h('div', { class: 'bubble pre' }, rich(m.content)));
      if (m.role === 'assistant' && m.undoable && i === lastUndoableIndex() && canUndo()) el.append(undoBtn);
      return el;
    });
    if (!messages.length && !live) nodes.push(h('div', { class: 'chat-empty' }, icon('wand', 30), h('div', { class: 'muted' }, 'Расскажите, какой ролик нужен. Файлы из проекта можно упомянуть через @.'),
      h('div', { class: 'chips' }, SUGGEST.map((s) => h('button', { class: 'chip', onclick: () => { input.value = s; input.focus(); autosize(); } }, s)))));
    if (live) {
      nodes.push(h('div', { class: 'msg assistant live' }, h('div', { class: 'bubble' },
        h('div', { class: 'live-head' }, h('span', { class: 'spinner' }), ' ', cancelFlag ? 'Отменяю…' : 'Монтажёр работает…'),
        h('ul', { class: 'events' }, live.events.slice(-8).map((e) => h('li', { class: e.type }, e.text))))));
    }
    if (renderJobCtl?.el) nodes.push(renderJobCtl.el);
    mount(list, nodes);
    list.scrollTop = list.scrollHeight;
  }
  const lastUndoableIndex = () => { for (let i = messages.length - 1; i >= 0; i--) if (messages[i].undoable) return i; return -1; };
  function doUndo() {
    if (undo()) { const i = lastUndoableIndex(); if (i >= 0) messages[i].undoable = false; save(); draw(); toast('Правка отменена'); }
  }

  // ---------- ввод ----------
  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(140, input.scrollHeight)}px`; };
  function insertAtCursor(txt) {
    const s = input.selectionStart ?? input.value.length; const e = input.selectionEnd ?? s;
    input.value = input.value.slice(0, s) + txt + input.value.slice(e);
    input.selectionStart = input.selectionEnd = s + txt.length; autosize();
  }
  function projectAssets() { return E.projectAssetIds(state.project).map(getAsset).filter(Boolean); }
  function updateMention() {
    const s = input.selectionStart ?? 0;
    const before = input.value.slice(0, s);
    const m = /(^|\s)@([^\s@\[\]]*)$/.exec(before);
    if (!m) { mentionBox.hidden = true; return; }
    const q = m[2].toLowerCase();
    let items = projectAssets();
    if (!items.length) items = [...state.assets.values()];
    items = items.filter((a) => a.name.toLowerCase().includes(q)).slice(0, 8);
    if (!items.length) { mount(mentionBox, h('div', { class: 'muted small pad' }, 'Нет подходящих файлов. Добавьте их в «Материалы».')); mentionBox.hidden = false; return; }
    mount(mentionBox, items.map((a) => h('button', { class: 'mention-item', onclick: () => pickMention(a, m[2].length) }, icon(a.kind === 'video' ? 'video' : a.kind === 'image' ? 'image' : 'music', 18), h('span', {}, a.name))));
    mentionBox.hidden = false;
  }
  function pickMention(a, qlen) {
    const s = input.selectionStart; const before = input.value.slice(0, s - qlen - 1); const after = input.value.slice(s);
    const tag = `@[${a.name}] `;
    input.value = before + tag + after; input.selectionStart = input.selectionEnd = before.length + tag.length;
    mentionMap.set(a.name, a.id); mentionBox.hidden = true; input.focus(); autosize();
  }
  input.addEventListener('input', () => { autosize(); updateMention(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(min-width: 900px)').matches) { e.preventDefault(); send(); } });
  input.addEventListener('blur', () => setTimeout(() => { mentionBox.hidden = true; }, 200));

  async function attach() {
    const files = await pickFiles('video/*,image/*,audio/*', true);
    const assets = await uploadFlow(files, { addToProject: true });
    for (const a of assets) { mentionMap.set(a.name, a.id); insertAtCursor(`@[${a.name}] `); }
    if (assets.length) input.focus();
  }

  // ---------- отправка ----------
  async function send() {
    if (running) return;
    const text = input.value.trim();
    if (!text) return;
    if (!state.project) return;
    if (!aiConfigured()) { toast('AI не настроен — откройте настройки.', { type: 'error' }); return; }
    const ids = new Set();
    for (const m of text.matchAll(/@\[([^\]]+)\]/g)) {
      const name = m[1];
      const id = mentionMap.get(name) || [...state.assets.values()].find((a) => a.name === name)?.id;
      if (id) ids.add(id);
    }
    messages.push({ role: 'user', content: text, ts: Date.now() });
    input.value = ''; autosize(); mentionBox.hidden = true;
    running = true; cancelFlag = false; live = { events: [] }; renderJobCtl = null;
    mount(sendBtn, icon('stop', 22)); sendBtn.classList.add('stop'); sendBtn.setAttribute('aria-label', 'Отмена');
    sendBtn.disabled = false;
    save(); draw();
    try {
      await ensureModel();
      const history = messages.filter((m) => !m.error && m.kind !== 'sys').slice(-20).map((m) => ({ role: m.role, content: m.content }));
      const { chatId: cid } = await api.chatStart(chatBody({ project: JSON.parse(JSON.stringify(state.project)), messages: history, mentions: [...ids] }));
      chatId = cid;
      let since = 0; let fails = 0;
      for (;;) {
        await sleep(1000);
        let r;
        try { r = await api.chatPoll(cid, since); fails = 0; } catch (e) {
          if (cancelFlag) break;
          if (e.network && ++fails < 6) continue;
          throw e;
        }
        for (const ev of r.events || []) { live.events.push(ev); since = Math.max(since, (ev.i ?? since) + 1); }
        draw();
        if (r.status === 'done') {
          let changed = false;
          if (r.project) changed = replaceProject(r.project, { source: 'ai' });
          messages.push({ role: 'assistant', content: r.reply || (changed ? 'Готово, проект обновлён.' : 'Готово.'), ts: Date.now(), undoable: changed });
          live = null; running = false;
          if (changed) startAutoPreview();
          break;
        }
        if (r.status === 'error') throw new Error(r.error || 'AI вернул ошибку.');
        if (cancelFlag) break;
      }
      if (cancelFlag && running) { messages.push({ role: 'assistant', content: 'Остановлено.', ts: Date.now(), kind: 'sys' }); }
    } catch (e) {
      messages.push({ role: 'assistant', content: cancelFlag ? 'Остановлено.' : (e.message || 'Не удалось выполнить запрос.'), error: !cancelFlag, ts: Date.now(), kind: 'sys' });
    }
    live = null; running = false; cancelFlag = false; chatId = null;
    mount(sendBtn, icon('send', 22)); sendBtn.classList.remove('stop'); sendBtn.setAttribute('aria-label', 'Отправить');
    drawHint(); save(); draw();
  }
  async function cancel() {
    if (!running) return;
    cancelFlag = true; draw();
    if (chatId) { try { await api.chatCancel(chatId); } catch { /* ignore */ } }
  }

  // ---------- авто-превью после правки AI ----------
  function startAutoPreview() {
    renderJobCtl?.job?.cancel();
    if (!state.project.scenes.length) return;
    const fill = h('div', { class: 'bar-fill' }); const txt = h('span', { class: 'muted small' }, 'Готовлю предпросмотр…');
    const btn = h('button', { class: 'btn sm primary', hidden: true }, icon('play', 16), ' Смотреть');
    const el = h('div', { class: 'msg assistant' }, h('div', { class: 'bubble render-card' }, h('div', { class: 'row gap' }, icon('film', 18), h('b', {}, 'Предпросмотр от сервера')), h('div', { class: 'bar' }, fill), txt, btn));
    const job = runRender('preview', (j) => { fill.style.width = `${Math.round((j.progress || 0) * 100)}%`; txt.textContent = `${j.stage || 'Рендер'} — ${Math.round((j.progress || 0) * 100)}%`; });
    renderJobCtl = { el, job };
    job.promise.then((j) => {
      fill.style.width = '100%'; txt.textContent = 'Готово'; btn.hidden = false;
      btn.onclick = () => showVideoModal(j.url, { title: 'Предпросмотр от сервера', name: 'creallcut_preview.mp4' });
    }).catch((e) => { txt.textContent = /отменён/i.test(e.message) ? 'Рендер отменён' : `Предпросмотр не готов: ${e.message}`; });
    draw();
  }

  const unsubs = [on('server', drawHint), on('settings', drawHint), on('history', () => { if (!running) draw(); })];
  load();
  return () => { unsubs.forEach((u) => u()); renderJobCtl?.job?.cancel(); };
}
