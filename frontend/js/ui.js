// creallcut — UI-хелперы: экранирование, DOM-билдер, иконки, toast, модалки, bottom sheet, контролы.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const r1 = (v) => Math.round(v * 10) / 10;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function debounce(fn, ms) {
  let t = 0;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.flush = (...a) => { clearTimeout(t); fn(...a); };
  d.cancel = () => clearTimeout(t);
  return d;
}

export const fmtClock = (s) => { s = Math.max(0, s || 0); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
export const fmtTime = (s) => { s = Math.max(0, s || 0); const r = s % 60; return `${Math.floor(s / 60)}:${r < 10 ? '0' : ''}${r.toFixed(1)}`; };
export const fmtSize = (b) => {
  if (!b) return '';
  if (b < 1024) return `${b} Б`;
  if (b < 1048576) return `${(b / 1024).toFixed(0)} КБ`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(1)} МБ`;
  return `${(b / 1073741824).toFixed(2)} ГБ`;
};
export const fmtDate = (ts) => {
  try { return new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
};

// ---------- DOM-билдер: строки всегда попадают как текст (безопасно) ----------
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  const late = [];
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected' || k === 'indeterminate') late.push([k, v]);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, kids);
  for (const [k, v] of late) el[k] = v;
  return el;
}
export function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}
export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }
export function mount(el, ...kids) { clear(el); return append(el, kids); }

// ---------- Иконки ----------
const ICONS = {
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  film: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z" fill="currentColor"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  timeline: '<rect x="3" y="5" width="10" height="4" rx="1.5"/><rect x="8" y="10" width="13" height="4" rx="1.5"/><rect x="3" y="15" width="8" height="4" rx="1.5"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  clip: '<path d="m21 11-9 9a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8"/>',
  download: '<path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/>',
  upload: '<path d="M12 16V5m0 0-4 4m4-4 4 4M5 20h14"/>',
  share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="m8.2 10.8 7.6-3.6M8.2 13.2l7.6 3.6"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  prev: '<path d="M6 5v14"/><path d="M19 5v14L9 12z" fill="currentColor"/>',
  next: '<path d="M18 5v14"/><path d="M5 5v14l10-7z" fill="currentColor"/>',
  zoomin: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5M8.5 11h5M11 8.5v5"/>',
  zoomout: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5M8.5 11h5"/>',
  fit: '<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  shape: '<rect x="4" y="4" width="16" height="16" rx="3"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-8 8"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="3"/><path d="m16 10 5-3v10l-5-3z"/>',
  music: '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
  subs: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 11h4M13 11h4M7 15h2M12 15h5"/>',
  send: '<path d="M4 12 20 4l-6 16-3-7z"/>',
  wand: '<path d="m5 19 9-9M14 4v3M12.5 5.5h3M19 9v3M17.5 10.5h3M8 5v2M7 6h2"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  scene: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14-4M4 4v4h4M4 13a8 8 0 0 0 14 4M20 20v-4h-4"/>',
  home: '<path d="m4 11 8-7 8 7M6 10v10h12V10"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5"/>',
  alert: '<path d="M12 4 2.5 20h19zM12 10v4M12 17v.5"/>',
};
export function icon(name, size = 22) {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  return t.content.firstChild;
}

// ---------- Toast ----------
export function toast(msg, opts = {}) {
  const box = document.getElementById('toasts');
  if (!box) return { close() {} };
  const { type = 'info', action = null, ms = type === 'error' ? 6500 : 3800 } = opts;
  const el = h('div', { class: `toast ${type}` }, h('span', { class: 'toast-msg' }, msg));
  const close = () => { el.classList.remove('in'); setTimeout(() => el.remove(), 250); };
  if (action) el.append(h('button', { class: 'toast-act', onclick: () => { close(); action.fn(); } }, action.label));
  box.append(el);
  while (box.children.length > 3) box.firstChild.remove();
  requestAnimationFrame(() => el.classList.add('in'));
  if (ms > 0) setTimeout(close, ms);
  return { close };
}
export const toastError = (e, prefix = '') => toast((prefix ? prefix + ' ' : '') + (e?.message || String(e)), { type: 'error' });

// ---------- Модалки / bottom sheet ----------
const stack = [];
export function openModal({ title = '', body = null, actions = [], sheet = true, wide = false, onClose = null, closable = true, cls = '' } = {}) {
  const back = h('div', { class: 'modal-back' });
  const box = h('div', { class: `modal${sheet ? ' sheet' : ''}${wide ? ' wide' : ''} ${cls}`, role: 'dialog', 'aria-modal': 'true' });
  let closed = false;
  const ctrl = {
    el: box, back,
    close() {
      if (closed) return; closed = true;
      const i = stack.indexOf(ctrl); if (i >= 0) stack.splice(i, 1);
      back.classList.remove('in');
      setTimeout(() => back.remove(), 220);
      onClose?.();
    },
    setBody(n) { mount(bodyEl, n); },
  };
  const head = h('div', { class: 'modal-head' },
    h('div', { class: 'modal-grip' }),
    h('div', { class: 'modal-title' }, title),
    closable ? h('button', { class: 'ibtn', 'aria-label': 'Закрыть', onclick: () => ctrl.close() }, icon('close')) : null);
  const bodyEl = h('div', { class: 'modal-body' }, body);
  box.append(head, bodyEl);
  if (actions.length) {
    box.append(h('div', { class: 'modal-foot' }, actions.map((a) => h('button', {
      class: `btn ${a.kind || ''}`,
      onclick: async (ev) => {
        const b = ev.currentTarget; b.disabled = true;
        try { const r = await a.onClick?.(ctrl); if (r !== false) ctrl.close(); } finally { b.disabled = false; }
      },
    }, a.label))));
  }
  back.append(box);
  back.addEventListener('pointerdown', (e) => { if (e.target === back && closable) ctrl.close(); });
  document.body.append(back);
  stack.push(ctrl);
  requestAnimationFrame(() => back.classList.add('in'));
  return ctrl;
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && stack.length) {
    const top = stack[stack.length - 1];
    if (top.back.isConnected) top.close();
  }
});
export const hasModal = () => stack.length > 0;

export function confirmDialog(text, { okLabel = 'Да', cancelLabel = 'Отмена', danger = false, title = 'Подтверждение' } = {}) {
  return new Promise((res) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; res(v); } };
    openModal({
      title, body: h('p', { class: 'pre' }, text), sheet: true, onClose: () => fin(false),
      actions: [
        { label: cancelLabel, kind: 'ghost', onClick: () => fin(false) },
        { label: okLabel, kind: danger ? 'danger' : 'primary', onClick: () => fin(true) },
      ],
    });
  });
}
export function promptDialog(title, value = '', { placeholder = '', okLabel = 'Готово', multiline = false } = {}) {
  return new Promise((res) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; res(v); } };
    const inp = multiline ? h('textarea', { rows: 4, placeholder, value }) : h('input', { type: 'text', placeholder, value });
    const m = openModal({
      title, body: inp, onClose: () => fin(null),
      actions: [{ label: 'Отмена', kind: 'ghost', onClick: () => fin(null) }, { label: okLabel, kind: 'primary', onClick: () => fin(inp.value) }],
    });
    setTimeout(() => { inp.focus(); inp.select?.(); }, 120);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !multiline) { fin(inp.value); m.close(); } });
  });
}
export function progressBox(title, { onCancel = null } = {}) {
  const fill = h('div', { class: 'bar-fill' });
  const txt = h('div', { class: 'muted small center' }, '');
  const m = openModal({
    title, closable: false, body: h('div', { class: 'col gap' }, h('div', { class: 'bar' }, fill), txt),
    actions: onCancel ? [{ label: 'Отмена', kind: 'ghost', onClick: () => { onCancel(); } }] : [],
  });
  return {
    set(f, t) { fill.style.width = `${Math.round(clamp(f || 0, 0, 1) * 100)}%`; if (t != null) txt.textContent = t; },
    close: m.close, el: m.el,
  };
}

// ---------- Файлы ----------
export function pickFiles(accept = '', multiple = true) {
  return new Promise((res) => {
    const inp = h('input', { type: 'file', accept, multiple: multiple || null, style: { display: 'none' } });
    inp.addEventListener('change', () => { res([...inp.files]); inp.remove(); });
    inp.addEventListener('cancel', () => { res([]); inp.remove(); });
    document.body.append(inp);
    inp.click();
  });
}

// ---------- Контролы формы ----------
export function fld(label, control, hint) {
  return h('div', { class: 'fld' }, label ? h('div', { class: 'lbl-row' }, h('span', { class: 'lbl' }, label)) : null, control, hint ? h('div', { class: 'hint' }, hint) : null);
}
export function ctlRange({ label, value, min, max, step = 0.01, fmt = (v) => String(v), onInput }) {
  const out = h('span', { class: 'val' }, fmt(value));
  const inp = h('input', { type: 'range', min, max, step, value });
  inp.addEventListener('input', () => { const v = +inp.value; out.textContent = fmt(v); onInput(v); });
  return h('div', { class: 'fld' }, h('div', { class: 'lbl-row' }, h('span', { class: 'lbl' }, label), out), inp);
}
export function ctlNum({ label, value, min, max, step = 0.1, unit = '', onInput, hint }) {
  const inp = h('input', { type: 'number', inputmode: 'decimal', min, max, step, value: value == null ? '' : r2(value) });
  inp.addEventListener('input', () => { const v = parseFloat(inp.value.replace(',', '.')); if (Number.isFinite(v)) onInput(v); });
  return h('div', { class: 'fld' }, h('div', { class: 'lbl-row' }, h('span', { class: 'lbl' }, label), unit ? h('span', { class: 'val' }, unit) : null), inp, hint ? h('div', { class: 'hint' }, hint) : null);
}
const r2 = (v) => Math.round(v * 100) / 100;
export function ctlText({ label, value, onInput, placeholder = '', multiline = false, rows = 3, hint }) {
  const inp = multiline ? h('textarea', { rows, placeholder, value }) : h('input', { type: 'text', placeholder, value });
  inp.addEventListener('input', () => onInput(inp.value));
  return h('div', { class: 'fld' }, label ? h('div', { class: 'lbl-row' }, h('span', { class: 'lbl' }, label)) : null, inp, hint ? h('div', { class: 'hint' }, hint) : null);
}
export function ctlSelect({ label, value, options, onChange }) {
  const sel = h('select', {}, options.map(([v, l]) => h('option', { value: v, selected: v === value || null }, l)));
  sel.value = value;
  sel.addEventListener('change', () => onChange(sel.value));
  return h('div', { class: 'fld' }, label ? h('div', { class: 'lbl-row' }, h('span', { class: 'lbl' }, label)) : null, sel);
}
export function ctlColor({ label, value, onInput }) {
  const inp = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(value || '') ? value : '#ffffff' });
  inp.addEventListener('input', () => onInput(inp.value));
  return h('div', { class: 'fld fld-color' }, h('span', { class: 'lbl' }, label), inp);
}
export function ctlToggle({ label, value, onChange, hint }) {
  const inp = h('input', { type: 'checkbox', checked: !!value });
  inp.addEventListener('change', () => onChange(inp.checked));
  return h('label', { class: 'fld fld-toggle' }, h('span', { class: 'tgl-text' }, h('span', { class: 'lbl' }, label), hint ? h('span', { class: 'hint' }, hint) : null), inp, h('span', { class: 'tgl' }));
}
export function ctlSeg({ label, value, options, onChange }) {
  const wrap = h('div', { class: 'seg' });
  const draw = (v) => {
    mount(wrap, options.map(([ov, ol]) => h('button', { type: 'button', class: ov === v ? 'on' : '', onclick: () => { draw(ov); onChange(ov); } }, ol)));
  };
  draw(value);
  return h('div', { class: 'fld' }, label ? h('div', { class: 'lbl-row' }, h('span', { class: 'lbl' }, label)) : null, wrap);
}
export function ctlChips({ label, values, options, onChange }) {
  const set = new Set(values);
  const wrap = h('div', { class: 'chips' });
  const draw = () => mount(wrap, options.map(([v, l]) => h('button', {
    type: 'button', class: `chip${set.has(v) ? ' on' : ''}`,
    onclick: () => { set.has(v) ? set.delete(v) : set.add(v); draw(); onChange(options.map((o) => o[0]).filter((x) => set.has(x))); },
  }, l)));
  draw();
  return h('div', { class: 'fld' }, label ? h('div', { class: 'lbl-row' }, h('span', { class: 'lbl' }, label)) : null, wrap);
}
export function section(title, ...kids) {
  const open = !/^~/.test(title);
  return h('details', { class: 'sec', open: open || null }, h('summary', {}, title.replace(/^~/, '')), h('div', { class: 'sec-body' }, kids));
}
export function emptyState(iconName, title, text, action) {
  return h('div', { class: 'empty' }, h('div', { class: 'empty-ic' }, icon(iconName, 34)), h('div', { class: 'empty-t' }, title), text ? h('div', { class: 'muted small' }, text) : null, action || null);
}
