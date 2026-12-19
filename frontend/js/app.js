// creallcut — точка входа: роутинг экранов (главная, рабочее пространство, медиатека, настройки).
import { ASPECTS } from './schema.js';
import {
  state, on, listRecent, removeRecent, createProject, loadProject, openProject, closeProject, lastProjectId,
  undo, redo, canUndo, canRedo, settings, flushSave,
} from './store.js';
import { checkServer, loadAssets } from './api.js';
import { h, icon, mount, toast, confirmDialog, promptDialog, emptyState, fmtDate, fmtClock, hasModal } from './ui.js';
import { player, mountPreviewPane } from './preview.js';
import { mountTimeline } from './timeline.js';
import { mountChat } from './chat.js';
import { mountInspector, openAddSheet } from './inspector.js';
import { mountMaterials, mountLibraryScreen } from './library.js';
import { mountSettingsScreen } from './settings.js';
import { openExport } from './export.js';
import * as E from './edit.js';

const app = document.getElementById('app');
let cleanup = [];
const runCleanup = () => { cleanup.forEach((f) => { try { f(); } catch (e) { console.error(e); } }); cleanup = []; };

on('saveerror', () => toast('Не удалось сохранить проект в браузере (память переполнена). Освободите место.', { type: 'error' }));

// ---------- общий каркас экрана с шапкой ----------
function screen(title, { back = '#/', right = null } = {}) {
  const body = h('div', { class: 'screen-body' });
  const root = h('div', { class: 'screen' },
    h('header', { class: 'topbar' }, back ? h('a', { class: 'ibtn', href: back, 'aria-label': 'Назад' }, icon('back')) : null, h('h1', { class: 'top-title' }, title), right),
    body);
  mount(app, root);
  return body;
}

// ---------- главная ----------
function homeScreen() {
  const root = h('div', { class: 'screen home' });
  const banner = h('div', {});
  const drawBanner = () => {
    const st = state.serverStatus;
    if (st === 'ok') mount(banner, '');
    else if (st === 'unknown') mount(banner, h('div', { class: 'banner info' }, h('span', { class: 'spinner' }), h('div', {}, 'Проверяю сервер…')));
    else mount(banner, h('div', { class: 'banner warn' }, icon('alert', 22),
      h('div', { class: 'grow' }, h('b', {}, st === 'auth' ? 'Нужен токен доступа' : 'Подключите сервер'), h('div', { class: 'small' }, st === 'auth' ? 'Сервер отклонил токен. Проверьте его в настройках.' : 'Для рендера, медиатеки и AI нужен бэкенд creallcut. Ручной монтаж работает и без него.')),
      h('a', { class: 'btn primary', href: '#/settings' }, 'В настройки')));
  };
  let aspect = '16:9';
  const nameInp = h('input', { type: 'text', placeholder: 'Название проекта', maxlength: '80', 'aria-label': 'Название проекта' });
  const aspBox = h('div', { class: 'aspects' });
  const drawAsp = () => mount(aspBox, Object.entries(ASPECTS).map(([k, v]) => {
    const r = v.width / v.height; const w = r >= 1 ? 34 : 34 * r; const hh = r >= 1 ? 34 / r : 34;
    return h('button', { class: `asp${k === aspect ? ' on' : ''}`, onclick: () => { aspect = k; drawAsp(); } },
      h('span', { class: 'asp-shape', style: { width: `${w}px`, height: `${hh}px` } }), h('span', {}, k));
  }));
  const create = () => { createProject(nameInp.value, aspect); location.hash = `#/p/${state.project.id}`; };
  nameInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') create(); });
  drawAsp();

  const recent = h('div', { class: 'col gap-s' });
  const drawRecent = () => {
    const items = listRecent();
    mount(recent, items.length ? items.map((r) => h('div', { class: 'rcard' },
      h('a', { class: 'rcard-main', href: `#/p/${r.id}` },
        h('div', { class: 'rthumb' }, h('span', { style: { aspectRatio: `${r.width} / ${r.height}` } })),
        h('div', { class: 'rtext' }, h('div', { class: 'rname' }, r.name), h('div', { class: 'muted small' }, `${r.width}×${r.height} · ${r.scenes} сцен · ${fmtClock(r.duration)} · ${fmtDate(r.updatedAt)}`))),
      h('button', { class: 'ibtn', 'aria-label': 'Удалить проект', onclick: async () => { if (await confirmDialog(`Удалить проект «${r.name}» с этого устройства?`, { danger: true, okLabel: 'Удалить' })) { removeRecent(r.id); drawRecent(); } } }, icon('trash', 20))))
      : emptyState('film', 'Проектов пока нет', 'Создайте первый — это займёт несколько секунд.'));
  };
  drawRecent();

  root.append(
    h('header', { class: 'home-head' }, h('div', { class: 'logo' }, h('span', { class: 'logo-mark' }, icon('play', 20)), h('span', { class: 'logo-text' }, 'creallcut')),
      h('a', { class: 'ibtn', href: '#/settings', 'aria-label': 'Настройки' }, icon('gear'))),
    h('div', { class: 'home-body' }, banner,
      h('section', { class: 'card col gap' }, h('h2', {}, 'Создать проект'), nameInp, aspBox, h('button', { class: 'btn primary big', onclick: create }, icon('plus', 20), ' Создать и открыть')),
      h('div', { class: 'tiles' },
        h('a', { class: 'tile', href: '#/library' }, icon('folder', 26), h('b', {}, 'Медиатека'), h('span', { class: 'muted small' }, 'Все файлы на сервере')),
        h('a', { class: 'tile', href: '#/settings' }, icon('wand', 26), h('b', {}, 'Настройки AI'), h('span', { class: 'muted small' }, 'Сервер, ключи, модель'))),
      h('section', { class: 'col gap-s' }, h('h2', {}, 'Недавние проекты'), recent)));
  mount(app, root);
  drawBanner();
  cleanup.push(on('server', drawBanner));
}

// ---------- рабочее пространство ----------
const TABS = [['preview', 'Предпросмотр', 'film'], ['chat', 'Чат', 'chat'], ['library', 'Материалы', 'folder'], ['timeline', 'Таймлайн', 'timeline'], ['inspector', 'Правка', 'sliders']];
const RIGHT = ['chat', 'library', 'inspector'];
let lastTab = 'preview';

function workspace(id) {
  const proj = loadProject(id);
  if (!proj) { toast('Проект не найден.', { type: 'error' }); location.hash = '#/'; return; }
  if (state.project?.id !== id) openProject(proj);

  const ws = h('div', { class: 'ws' });
  const undoBtn = h('button', { class: 'ibtn', 'aria-label': 'Отменить', onclick: () => undo() }, icon('undo'));
  const redoBtn = h('button', { class: 'ibtn', 'aria-label': 'Повторить', onclick: () => redo() }, icon('redo'));
  const title = h('button', { class: 'top-title linkish', onclick: async () => { const n = await promptDialog('Название проекта', state.project.name); if (n && n.trim()) E.updateProject({ name: n.trim() }); } }, state.project.name);
  const top = h('header', { class: 'topbar' }, h('a', { class: 'ibtn', href: '#/', 'aria-label': 'На главную' }, icon('back')), title, undoBtn, redoBtn,
    h('button', { class: 'btn primary exp', onclick: openExport }, icon('download', 18), h('span', {}, ' Экспорт')));

  const panePreview = h('section', { class: 'pane pane-preview' });
  const paneChat = h('section', { class: 'pane pane-chat' });
  const paneLib = h('section', { class: 'pane pane-library' });
  const paneTl = h('section', { class: 'pane pane-timeline' });
  const paneIns = h('section', { class: 'pane pane-inspector' });
  const side = h('div', { class: 'side' }, paneChat, paneLib, paneIns);
  const rightTabs = h('div', { class: 'right-tabs' });
  const main = h('main', { class: 'ws-main' }, panePreview, paneTl, side);
  const nav = h('nav', { class: 'bottom-nav', 'aria-label': 'Разделы' });

  const setTab = (t) => {
    lastTab = t; ws.dataset.tab = t;
    if (RIGHT.includes(t)) ws.dataset.right = t;
    else if (!ws.dataset.right) ws.dataset.right = 'chat';
    mount(nav, TABS.map(([k, l, ic]) => h('button', { class: k === t ? 'on' : '', onclick: () => setTab(k), 'aria-label': l }, icon(ic, 22), h('span', {}, l))));
    mount(rightTabs, TABS.filter(([k]) => RIGHT.includes(k)).map(([k, l, ic]) => h('button', { class: k === ws.dataset.right ? 'on' : '', onclick: () => setTab(k) }, icon(ic, 18), ' ', l)));
  };
  side.prepend(rightTabs);
  ws.append(top, main, nav);
  mount(app, ws);
  setTab(lastTab);

  cleanup.push(mountPreviewPane(panePreview));
  cleanup.push(mountChat(paneChat));
  paneLib.append(); cleanup.push(mountMaterials(paneLib));
  cleanup.push(mountTimeline(paneTl));
  cleanup.push(mountInspector(paneIns));

  // FAB «+»
  const fab = h('button', { class: 'fab', 'aria-label': 'Добавить', onclick: openAddSheet }, icon('plus', 26));
  ws.append(fab);

  const upd = () => { undoBtn.disabled = !canUndo(); redoBtn.disabled = !canRedo(); title.textContent = state.project?.name || ''; };
  cleanup.push(on('history', upd), on('project', upd)); upd();

  const key = (e) => {
    if (hasModal() || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.code === 'Space') { e.preventDefault(); player.toggle(); }
    else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      const s = state.sel;
      if (s.kind === 'layer') E.deleteLayer(s.sceneId, s.layerId); else if (s.kind === 'audio') E.deleteAudio(s.audioId); else if (s.kind === 'cue') E.deleteCue(s.cueIdx);
    }
  };
  window.addEventListener('keydown', key);
  cleanup.push(() => window.removeEventListener('keydown', key));
  cleanup.push(() => { player.pause(); flushSave(); });

  if (state.serverStatus === 'ok') loadAssets().catch(() => {});
  cleanup.push(on('server', () => { if (state.serverStatus === 'ok') loadAssets().catch(() => {}); }));
}

// ---------- роутер ----------
function route() {
  runCleanup();
  const hash = location.hash || '#/';
  const m = /^#\/p\/([^/?]+)/.exec(hash);
  if (m) return workspace(decodeURIComponent(m[1]));
  closeProject();
  if (hash.startsWith('#/settings')) { const b = screen('Настройки'); cleanup.push(mountSettingsScreen(b)); return undefined; }
  if (hash.startsWith('#/library')) { const b = screen('Медиатека'); cleanup.push(mountLibraryScreen(b)); return undefined; }
  return homeScreen();
}
window.addEventListener('hashchange', route);

// ---------- запуск ----------
(async function boot() {
  route();
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('sw.js').catch(() => {});
  await checkServer();
  if (state.serverStatus === 'ok') loadAssets().catch(() => {});
  void settings; void lastProjectId;
})();
