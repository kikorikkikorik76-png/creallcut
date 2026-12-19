// creallcut — canvas-композитор и плеер. Формулы совпадают со schema.js
// (layerAnimState, sceneStarts, totalDuration, transitionOverlap, layerDuration).
import { sceneStarts, totalDuration, layerAnimState, layerDuration, transitionOverlap } from './schema.js';
import { state, on, getAsset, setTime } from './store.js';
import { assetPlayUrl, assetFullUrl, assetThumbUrl } from './api.js';
import { h, icon, clamp, fmtTime, mount } from './ui.js';
import { openPreviewRender } from './export.js';

const FONT_FAMILY = {
  sans: '"Inter","Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif',
  serif: 'Georgia,"Times New Roman",serif',
  mono: '"SFMono-Regular",Consolas,"Courier New",monospace',
  display: 'Impact,"Arial Black","Segoe UI Black",sans-serif',
};
const MAX_SIDE = 1280;
const MAX_VIDEOS = 6;

function tryPlay(el) {
  const now = performance.now();
  if (el._pt && now - el._pt < 400) return;
  el._pt = now;
  try {
    const pr = el.play();
    if (pr && pr.catch) pr.catch(() => { el.muted = true; el.play().catch(() => {}); });
  } catch { /* ignore */ }
}

function wrapLines(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    const words = para.split(' ');
    let line = '';
    for (const w0 of words) {
      let w = w0;
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width <= maxW || !line) {
        if (!line && ctx.measureText(w).width > maxW) {
          // слово длиннее строки — режем по символам
          let cur = '';
          for (const ch of w) {
            if (ctx.measureText(cur + ch).width > maxW && cur) { out.push(cur); cur = ch; } else cur += ch;
          }
          line = cur;
        } else line = test;
      } else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out;
}

function drawFit(ctx, src, sw, sh, bx, by, bw, bh, fit) {
  if (!sw || !sh) return;
  if (fit === 'stretch') { ctx.drawImage(src, bx, by, bw, bh); return; }
  const sr = sw / sh; const br = bw / bh;
  if (fit === 'cover') {
    let cw = sw; let ch = sh; let cx = 0; let cy = 0;
    if (sr > br) { cw = sh * br; cx = (sw - cw) / 2; } else { ch = sw / br; cy = (sh - ch) / 2; }
    ctx.drawImage(src, cx, cy, cw, ch, bx, by, bw, bh);
  } else {
    let dw = bw; let dh = bh;
    if (sr > br) dh = bw / sr; else dw = bh * sr;
    ctx.drawImage(src, bx + (bw - dw) / 2, by + (bh - dh) / 2, dw, dh);
  }
}

export class Player {
  constructor() {
    this.canvas = null; this.ctx = null; this.project = null;
    this.time = 0; this.playing = false; this.duration = 0; this.starts = [];
    this.imgs = new Map(); this.vids = new Map(); this.auds = new Map(); this.bufs = {};
    this.raf = 0; this.last = 0; this.dirty = true; this.frameNo = 0;
    this.subs = new Set(); this.slots = null; this.unsub = [];
    this.holder = null; this.exporting = false; this.silent = false;
  }

  // ----- подписка на время/состояние -----
  subscribe(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
  notify() { if (this.silent) return; for (const f of this.subs) { try { f(this.time, this.playing, this.duration); } catch (e) { console.error(e); } } setTime(this.time); }

  attach(canvas) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    if (!this.holder) {
      this.holder = h('div', { 'aria-hidden': 'true', style: { position: 'fixed', left: '0', top: '0', width: '2px', height: '2px', opacity: '0.01', pointerEvents: 'none', overflow: 'hidden', zIndex: '-1' } });
      document.body.append(this.holder);
    }
    this.unsub.push(on('project', () => { if (state.project) this.setProject(state.project); }));
    this.unsub.push(on('assets', () => { this.dirty = true; }));
    this.setProject(state.project);
    this.loop = this.loop.bind(this);
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }
  detach() {
    cancelAnimationFrame(this.raf); this.raf = 0;
    this.pause();
    this.unsub.forEach((u) => u()); this.unsub = [];
    for (const v of this.vids.values()) this.killMedia(v.el);
    this.vids.clear();
    for (const a of this.auds.values()) this.killMedia(a.el);
    this.auds.clear();
    this.canvas = null; this.ctx = null; this.project = null;
  }
  killMedia(el) { try { el.pause(); el.removeAttribute('src'); el.load(); el.remove(); } catch { /* ignore */ } }

  setProject(p) {
    this.project = p;
    this.starts = p ? sceneStarts(p) : [];
    this.duration = p ? totalDuration(p) : 0;
    if (this.time > this.duration) this.time = this.duration;
    this.dirty = true;
    this.notify();
  }

  // ----- управление -----
  play() {
    if (this.duration <= 0) return;
    if (this.time >= this.duration - 0.03) this.time = 0;
    this.playing = true; this.last = performance.now(); this.dirty = true;
    this.notify();
  }
  pause() { if (!this.playing) return; this.playing = false; this.dirty = true; this.notify(); }
  toggle() { this.playing ? this.pause() : this.play(); }
  seek(t) { this.time = clamp(t, 0, this.duration); this.dirty = true; this.notify(); }
  seekScene(dir) {
    const t = this.time + 0.01;
    if (dir > 0) { const n = this.starts.find((s) => s > t); this.seek(n == null ? this.duration : n); } else {
      const cur = [...this.starts].reverse().find((s) => s < t - 0.6);
      this.seek(cur == null ? 0 : cur);
    }
  }

  resize(cssW, cssH) {
    if (!this.canvas || !cssW || !cssH) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let w = cssW * dpr; let hh = cssH * dpr;
    const k = Math.min(1, MAX_SIDE / Math.max(w, hh));
    w = Math.max(2, Math.round(w * k)); hh = Math.max(2, Math.round(hh * k));
    if (this.canvas.width !== w || this.canvas.height !== hh) {
      this.canvas.width = w; this.canvas.height = hh; this.bufs = {};
    }
    this.dirty = true;
  }

  loop(now) {
    this.raf = requestAnimationFrame(this.loop);
    if (!this.canvas || document.hidden) { this.last = now; return; }
    if (this.playing) {
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.time += dt;
      if (this.time >= this.duration) { this.time = this.duration; this.playing = false; this.notify(); } else if ((this.frameNo & 1) === 0) this.notify();
    }
    this.last = now;
    if (this.playing || this.dirty) {
      this.dirty = false;
      try { this.draw(); } catch (e) { console.error(e); }
    }
  }

  // ----- кэши медиа -----
  buf(name) {
    let b = this.bufs[name];
    const W = this.canvas.width; const H = this.canvas.height;
    if (!b || b.canvas.width !== W || b.canvas.height !== H) {
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      b = this.bufs[name] = { canvas: c, ctx: c.getContext('2d') };
    }
    return b;
  }
  getImage(url) {
    if (!url) return null;
    let e = this.imgs.get(url);
    if (!e) {
      const img = new Image(); img.decoding = 'async';
      e = { img, ok: false, err: false };
      img.onload = () => { e.ok = true; this.dirty = true; };
      img.onerror = () => { e.err = true; };
      img.src = url;
      this.imgs.set(url, e);
      if (this.imgs.size > 60) this.imgs.delete(this.imgs.keys().next().value);
    }
    return e.ok ? e.img : null;
  }
  getVideo(asset, slotNo) {
    const key = `${asset.id}#${slotNo}`;
    let v = this.vids.get(key);
    const url = this.exporting ? assetFullUrl(asset) : assetPlayUrl(asset);
    if (v && v.url !== url) { this.killMedia(v.el); this.vids.delete(key); v = null; }
    if (!v) {
      const el = document.createElement('video');
      el.playsInline = true; el.setAttribute('playsinline', ''); el.preload = 'auto'; el.muted = true; el.loop = false;
      el.addEventListener('loadeddata', () => { this.dirty = true; });
      el.addEventListener('seeked', () => { this.dirty = true; });
      el.addEventListener('error', () => { v.err = true; this.dirty = true; });
      el.src = url;
      this.holder.append(el);
      v = { el, url, err: false, used: 0 };
      this.vids.set(key, v);
    }
    v.used = this.frameNo;
    return v;
  }
  evictVideos() {
    for (const [k, v] of this.vids) if (v.used !== this.frameNo && !v.el.paused) v.el.pause();
    if (this.vids.size <= MAX_VIDEOS) return;
    const old = [...this.vids.entries()].filter(([, v]) => v.used !== this.frameNo).sort((a, b) => a[1].used - b[1].used);
    while (this.vids.size > MAX_VIDEOS && old.length) { const [k, v] = old.shift(); this.killMedia(v.el); this.vids.delete(k); }
  }
  syncVideo(v, target, speed, vol, hasAudio) {
    const el = v.el; const dur = el.duration;
    const known = Number.isFinite(dur) && dur > 0;
    const tt = known ? clamp(target, 0, Math.max(0, dur - 0.05)) : Math.max(0, target);
    try { el.playbackRate = clamp(speed, 0.0625, 16); } catch { /* ignore */ }
    el.volume = clamp(vol, 0, 1);
    el.muted = !this.playing || !hasAudio;
    if (this.playing) {
      if (known && target >= dur - 0.05) {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - tt) > 0.1 && !el.seeking) el.currentTime = tt;
      } else {
        if (Math.abs(el.currentTime - tt) > 0.4 && !el.seeking) el.currentTime = tt;
        if (el.paused) tryPlay(el);
      }
    } else {
      if (!el.paused) el.pause();
      if (!el.seeking && Math.abs(el.currentTime - tt) > (this.exporting ? 0.004 : 0.03)) el.currentTime = tt;
    }
  }

  // ----- кадр -----
  draw() {
    const { ctx, canvas } = this;
    const W = canvas.width; const H = canvas.height;
    if (!ctx || !W) return;
    this.frameNo++;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.filter = 'none'; ctx.globalCompositeOperation = 'source-over';
    const p = this.project;
    if (!p || !p.scenes.length) { this.drawEmpty(ctx, W, H); if (!this.exporting) this.syncAudio(0); return; }
    const t = clamp(this.time, 0, Math.max(0, this.duration - 0.001));
    this.slots = new Map();
    const pfx = p.effects || [];
    const target = pfx.length ? this.buf('frame') : { ctx, canvas };
    this.compose(target.ctx, t, W, H);
    if (pfx.length) { ctx.clearRect(0, 0, W, H); this.fx(ctx, target.canvas, pfx, t, W, H); }
    this.drawSubs(ctx, t, W, H);
    this.evictVideos();
    if (!this.exporting) this.syncAudio(t);
  }
  // ----- покадровый режим для экспорта (без рендер-цикла и без звука) -----
  attachOffscreen(canvas) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.holder = h('div', { 'aria-hidden': 'true', style: { position: 'fixed', left: '0', top: '0', width: '2px', height: '2px', opacity: '0.01', pointerEvents: 'none', overflow: 'hidden', zIndex: '-1' } });
    document.body.append(this.holder);
    this.exporting = true; this.silent = true;
  }
  disposeOffscreen() {
    for (const v of this.vids.values()) this.killMedia(v.el);
    this.vids.clear(); this.imgs.clear(); this.holder?.remove(); this.holder = null; this.canvas = null; this.ctx = null;
  }
  mediaPending() {
    const w = [];
    for (const v of this.vids.values()) {
      const el = v.el;
      if (v.used === this.frameNo && !v.err && (el.seeking || el.readyState < 2)) {
        w.push(new Promise((res) => {
          const done = () => { clearTimeout(to); el.removeEventListener('seeked', done); el.removeEventListener('loadeddata', done); el.removeEventListener('error', done); res(); };
          const to = setTimeout(done, 8000);
          el.addEventListener('seeked', done); el.addEventListener('loadeddata', done); el.addEventListener('error', done);
        }));
      }
    }
    for (const e of this.imgs.values()) {
      if (!e.ok && !e.err) w.push(new Promise((res) => { const to = setTimeout(res, 8000); e.img.decode().then(() => { clearTimeout(to); res(); }, () => { clearTimeout(to); res(); }); }));
    }
    return w;
  }
  async renderAt(t) {
    this.time = t; this.draw();
    for (let i = 0; i < 4; i++) {
      const w = this.mediaPending();
      if (!w.length) break;
      await Promise.all(w);
      await new Promise((r) => setTimeout(r, 0));
      this.draw();
    }
  }

  drawEmpty(ctx, W, H) {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#171433'); g.addColorStop(1, '#0a1c2b');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `600 ${Math.round(H * 0.06)}px ${FONT_FAMILY.sans}`;
    ctx.fillText('Добавьте первую сцену', W / 2, H / 2);
  }

  sceneAt(t) {
    const sc = this.project.scenes; const st = this.starts;
    let i = 0;
    for (let k = sc.length - 1; k >= 0; k--) if (t >= st[k] - 1e-6) { i = k; break; }
    return i;
  }

  compose(ctx, t, W, H) {
    const p = this.project; const sc = p.scenes;
    const i = this.sceneAt(t);
    const prev = i > 0 ? sc[i - 1] : null;
    const ov = prev ? transitionOverlap(prev, sc[i]) : 0;
    const inTrans = prev && ov > 0 && t < this.starts[i] + ov;
    if (!inTrans) { this.renderScene(ctx, sc[i], t - this.starts[i], W, H); return; }
    const prog = clamp((t - this.starts[i]) / ov, 0, 1);
    const A = this.buf('A'); const B = this.buf('B');
    A.ctx.clearRect(0, 0, W, H); B.ctx.clearRect(0, 0, W, H);
    this.renderScene(A.ctx, prev, t - this.starts[i - 1], W, H, 'fxA');
    this.renderScene(B.ctx, sc[i], t - this.starts[i], W, H, 'fxB');
    ctx.save();
    this.drawTransition(ctx, prev.transition.type, prog, A.canvas, B.canvas, W, H);
    ctx.restore();
  }

  renderScene(ctx, scene, lt, W, H, fxName = 'fxS') {
    const fx = scene.effects || [];
    if (fx.length) {
      const b = this.buf(fxName);
      b.ctx.setTransform(1, 0, 0, 1, 0, 0); b.ctx.clearRect(0, 0, W, H);
      this.renderSceneRaw(b.ctx, scene, lt, W, H);
      ctx.clearRect(0, 0, W, H);
      this.fx(ctx, b.canvas, fx, lt, W, H);
    } else this.renderSceneRaw(ctx, scene, lt, W, H);
  }
  renderSceneRaw(ctx, scene, lt, W, H) {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.filter = 'none';
    this.drawBg(ctx, scene, lt, W, H);
    for (const layer of scene.layers) {
      if (lt < layer.start - 1e-6 || lt >= layer.start + layerDuration(layer, scene)) continue;
      this.drawLayer(ctx, layer, scene, lt, W, H);
    }
  }

  slotFor(assetId) { const n = this.slots.get(assetId) || 0; this.slots.set(assetId, n + 1); return n; }

  drawBg(ctx, scene, lt, W, H) {
    const bg = scene.bg;
    let drawn = false;
    if (bg.type === 'asset') {
      const a = getAsset(bg.assetId);
      if (a && (a.kind === 'image' || a.kind === 'video')) {
        const k = W / Math.max(1, this.project.width);
        ctx.save();
        const pad = bg.blur > 0 ? bg.blur * k * 2 : 0;
        if (bg.blur > 0) ctx.filter = `blur(${bg.blur * k}px)`;
        const zoom = bg.kenburns ? 1 + 0.12 * clamp(lt / Math.max(1, scene.duration), 0, 1) : 1;
        ctx.translate(W / 2, H / 2); ctx.scale(zoom, zoom); ctx.translate(-W / 2, -H / 2);
        let src = null; let sw = 0; let sh = 0;
        if (a.kind === 'image') { src = this.getImage(assetPlayUrl(a)); if (src) { sw = src.naturalWidth; sh = src.naturalHeight; } } else {
          const v = this.getVideo(a, this.slotFor(a.id));
          const dur = v.el.duration;
          let tt = lt; if (Number.isFinite(dur) && dur > 0) tt = lt % dur;
          this.syncVideo(v, tt, 1, 0, false);
          if (v.el.readyState >= 2 && v.el.videoWidth) { src = v.el; sw = v.el.videoWidth; sh = v.el.videoHeight; }
        }
        if (src) { drawFit(ctx, src, sw, sh, -pad, -pad, W + pad * 2, H + pad * 2, 'cover'); drawn = true; }
        ctx.restore();
      }
    }
    if (!drawn) {
      if (bg.type === 'color') { ctx.fillStyle = bg.color; ctx.fillRect(0, 0, W, H); } else {
        const ang = ((bg.angle + (bg.animated ? lt * 18 : 0)) * Math.PI) / 180;
        const dx = Math.cos(ang); const dy = Math.sin(ang);
        const len = Math.abs(W * dx) + Math.abs(H * dy);
        const cx = W / 2; const cy = H / 2;
        const g = ctx.createLinearGradient(cx - (dx * len) / 2, cy - (dy * len) / 2, cx + (dx * len) / 2, cy + (dy * len) / 2);
        const mid = bg.animated ? 0.5 + 0.12 * Math.sin(lt * 0.8) : 0.5;
        g.addColorStop(0, bg.color); g.addColorStop(mid, bg.color2); g.addColorStop(1, bg.color3);
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      }
    }
    if (bg.dim > 0) { ctx.fillStyle = `rgba(0,0,0,${bg.dim})`; ctx.fillRect(0, 0, W, H); }
  }

  drawLayer(ctx, L, scene, lt, W, H) {
    const st = layerAnimState(L, scene, lt);
    if (st.alpha <= 0.002) return;
    const bw = L.w * W; const bh = L.h * H;
    const cx = L.x * W + bw / 2 + st.dx * W; const cy = L.y * H + bh / 2 + st.dy * H;
    ctx.save();
    ctx.globalAlpha = clamp(st.alpha, 0, 1);
    ctx.translate(cx, cy); ctx.scale(st.scale, st.scale); ctx.translate(-bw / 2, -bh / 2);
    if (L.type === 'shape') { ctx.fillStyle = L.color; ctx.fillRect(0, 0, bw, bh); } else if (L.type === 'text') this.drawText(ctx, L, bw, bh, H);
    else this.drawMedia(ctx, L, scene, lt, bw, bh);
    ctx.restore();
  }

  drawMedia(ctx, L, scene, lt, bw, bh) {
    const a = getAsset(L.assetId);
    const placeholder = (msg) => {
      ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(0, 0, bw, bh);
      if (msg) {
        ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.font = `600 ${Math.max(10, Math.round(bh * 0.07))}px ${FONT_FAMILY.sans}`;
        ctx.fillText(msg, bw / 2, bh / 2, bw * 0.9);
      }
    };
    if (!a) { placeholder(L.assetId ? 'Файл не найден' : 'Нет файла'); return; }
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, bw, bh); ctx.clip();
    if (L.type === 'image') {
      const img = this.getImage(assetPlayUrl(a));
      if (!img) placeholder('Загрузка…');
      else {
        if (L.kenburns) {
          const z = 1 + 0.12 * clamp((lt - L.start) / Math.max(0.5, layerDuration(L, scene)), 0, 1);
          ctx.translate(bw / 2, bh / 2); ctx.scale(z, z); ctx.translate(-bw / 2, -bh / 2);
        }
        drawFit(ctx, img, img.naturalWidth, img.naturalHeight, 0, 0, bw, bh, L.fit);
      }
    } else {
      const v = this.getVideo(a, this.slotFor(a.id));
      this.syncVideo(v, L.in + (lt - L.start) * L.speed, L.speed, L.volume, a.hasAudio !== false);
      if (v.el.readyState >= 2 && v.el.videoWidth) drawFit(ctx, v.el, v.el.videoWidth, v.el.videoHeight, 0, 0, bw, bh, L.fit);
      else {
        const th = this.getImage(assetThumbUrl(a));
        if (th) drawFit(ctx, th, th.naturalWidth, th.naturalHeight, 0, 0, bw, bh, L.fit); else placeholder(v.err ? 'Ошибка видео' : '');
      }
    }
    ctx.restore();
  }

  drawText(ctx, L, bw, bh, H) {
    const px = Math.max(4, L.fontSize * H);
    const weight = L.font === 'display' ? 900 : (L.bold ? 700 : 400);
    ctx.font = `${weight} ${px}px ${FONT_FAMILY[L.font] || FONT_FAMILY.sans}`;
    ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round'; ctx.miterLimit = 2;
    const pad = px * 0.3;
    const lines = wrapLines(ctx, L.text, Math.max(px, bw - (L.bg ? pad * 2 : 0)));
    const lh = px * 1.2;
    const total = lines.length * lh;
    let y0 = 0;
    if (L.valign === 'middle') y0 = (bh - total) / 2; else if (L.valign === 'bottom') y0 = bh - total;
    const ax = L.align === 'left' ? (L.bg ? pad : 0) : L.align === 'right' ? bw - (L.bg ? pad : 0) : bw / 2;
    ctx.textAlign = L.align;
    if (L.bg) {
      let mw = 0; for (const ln of lines) mw = Math.max(mw, ctx.measureText(ln).width);
      const rw = mw + pad * 2; const rh = total + pad;
      const rx = L.align === 'left' ? 0 : L.align === 'right' ? bw - rw : (bw - rw) / 2;
      ctx.save(); ctx.globalAlpha *= L.bgOpacity; ctx.fillStyle = L.bg;
      const r = px * 0.25; ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(rx, y0 - pad / 2, rw, rh, r); else ctx.rect(rx, y0 - pad / 2, rw, rh);
      ctx.fill(); ctx.restore();
    }
    ctx.save();
    if (L.shadow) { ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = px * 0.12; ctx.shadowOffsetX = px * 0.03; ctx.shadowOffsetY = px * 0.04; }
    lines.forEach((ln, i) => {
      const y = y0 + i * lh + lh * 0.5 + px * 0.34; // середина строки
      if (L.stroke > 0) { ctx.lineWidth = L.stroke * px; ctx.strokeStyle = L.strokeColor; ctx.strokeText(ln, ax, y); }
      ctx.fillStyle = L.color; ctx.fillText(ln, ax, y);
    });
    ctx.restore();
  }

  drawSubs(ctx, t, W, H) {
    const s = this.project.subtitles;
    if (!s?.cues?.length) return;
    const cue = s.cues.find((c) => t >= c.start && t < c.end);
    if (!cue) return;
    const px = Math.max(8, s.style.fontSize * H);
    ctx.save();
    ctx.font = `700 ${px}px ${FONT_FAMILY.sans}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    const lines = wrapLines(ctx, cue.text, W * 0.9);
    const lh = px * 1.25; const total = lines.length * lh;
    const cy = s.style.y * H;
    if (s.style.box) {
      let mw = 0; for (const ln of lines) mw = Math.max(mw, ctx.measureText(ln).width);
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      const pad = px * 0.35; const rx = W / 2 - mw / 2 - pad; const ry = cy - total / 2 - pad * 0.6;
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(rx, ry, mw + pad * 2, total + pad * 1.2, px * 0.3); else ctx.rect(rx, ry, mw + pad * 2, total + pad * 1.2);
      ctx.fill();
    }
    lines.forEach((ln, i) => {
      const y = cy - total / 2 + lh * i + lh / 2;
      if (!s.style.box) { ctx.lineWidth = px * 0.14; ctx.strokeStyle = '#000'; ctx.strokeText(ln, W / 2, y); }
      ctx.fillStyle = s.style.color; ctx.fillText(ln, W / 2, y);
    });
    ctx.restore();
  }

  // ----- переходы -----
  drawTransition(ctx, type, p, A, B, W, H) {
    const draw = (c, x = 0, y = 0) => ctx.drawImage(c, x, y);
    const clipRect = (x, y, w, h2) => { ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h2); ctx.clip(); };
    const R = Math.hypot(W, H) / 2;
    switch (type) {
      case 'fadeblack': case 'fadewhite': {
        const col = type === 'fadeblack' ? '0,0,0' : '255,255,255';
        if (p < 0.5) { draw(A); ctx.fillStyle = `rgba(${col},${p * 2})`; } else { draw(B); ctx.fillStyle = `rgba(${col},${(1 - p) * 2})`; }
        ctx.fillRect(0, 0, W, H); break;
      }
      case 'wipeleft': draw(A); clipRect(W * (1 - p), 0, W * p, H); draw(B); ctx.restore(); break;
      case 'wiperight': draw(A); clipRect(0, 0, W * p, H); draw(B); ctx.restore(); break;
      case 'wipeup': draw(A); clipRect(0, H * (1 - p), W, H * p); draw(B); ctx.restore(); break;
      case 'wipedown': draw(A); clipRect(0, 0, W, H * p); draw(B); ctx.restore(); break;
      case 'slideleft': draw(A, -W * p, 0); draw(B, W * (1 - p), 0); break;
      case 'slideright': draw(A, W * p, 0); draw(B, -W * (1 - p), 0); break;
      case 'slideup': draw(A, 0, -H * p); draw(B, 0, H * (1 - p)); break;
      case 'slidedown': draw(A, 0, H * p); draw(B, 0, -H * (1 - p)); break;
      case 'smoothleft': case 'smoothright': {
        const s = type === 'smoothleft' ? 1 : -1;
        ctx.globalAlpha = 1 - p; draw(A, -s * W * p * 0.5, 0);
        ctx.globalAlpha = p; draw(B, s * W * (1 - p) * 0.5, 0); ctx.globalAlpha = 1; break;
      }
      case 'circleopen': draw(A); ctx.save(); ctx.beginPath(); ctx.arc(W / 2, H / 2, R * p, 0, Math.PI * 2); ctx.clip(); draw(B); ctx.restore(); break;
      case 'circleclose': draw(B); ctx.save(); ctx.beginPath(); ctx.arc(W / 2, H / 2, R * (1 - p), 0, Math.PI * 2); ctx.clip(); draw(A); ctx.restore(); break;
      case 'radial': {
        draw(A); ctx.save(); ctx.beginPath(); ctx.moveTo(W / 2, H / 2);
        ctx.arc(W / 2, H / 2, R * 1.05, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p); ctx.closePath(); ctx.clip(); draw(B); ctx.restore(); break;
      }
      case 'zoomin': {
        draw(B); const z = 1 + p * 0.6; ctx.globalAlpha = 1 - p;
        ctx.save(); ctx.translate(W / 2, H / 2); ctx.scale(z, z); ctx.translate(-W / 2, -H / 2); draw(A); ctx.restore(); ctx.globalAlpha = 1; break;
      }
      case 'pixelize': {
        draw(A); ctx.globalAlpha = p; draw(B); ctx.globalAlpha = 1;
        const s = 1 + 28 * Math.sin(p * Math.PI);
        if (s > 1.5) {
          const sw = Math.max(2, Math.round(W / s)); const sh = Math.max(2, Math.round(H / s));
          const small = this.pixBuf || (this.pixBuf = document.createElement('canvas'));
          small.width = sw; small.height = sh;
          small.getContext('2d').drawImage(ctx.canvas, 0, 0, sw, sh);
          ctx.save(); ctx.imageSmoothingEnabled = false; ctx.clearRect(0, 0, W, H); ctx.drawImage(small, 0, 0, W, H); ctx.restore();
        }
        break;
      }
      default: // fade, dissolve, distance, none
        draw(A); ctx.globalAlpha = p; draw(B); ctx.globalAlpha = 1;
    }
  }

  // ----- эффекты -----
  fx(ctx, src, effects, t, W, H) {
    const f = [];
    for (const e of effects) {
      if (e === 'grayscale') f.push('grayscale(1)');
      else if (e === 'sepia') f.push('sepia(0.9)');
      else if (e === 'blur') f.push(`blur(${Math.max(1, W * 0.006)}px)`);
      else if (e === 'sharpen') f.push('contrast(1.12) saturate(1.1)');
      else if (e === 'warm') f.push('sepia(0.25) saturate(1.25) hue-rotate(-8deg)');
      else if (e === 'cool') f.push('saturate(1.1) hue-rotate(12deg) brightness(0.98)');
      else if (e === 'contrast') f.push('contrast(1.35)');
      else if (e === 'film') f.push('sepia(0.2) contrast(1.1)');
    }
    ctx.save();
    ctx.filter = f.length ? f.join(' ') : 'none';
    ctx.drawImage(src, 0, 0);
    ctx.filter = 'none';
    if (effects.includes('mirror')) {
      ctx.translate(W, 0); ctx.scale(-1, 1); ctx.drawImage(src, 0, 0, W / 2, H, 0, 0, W / 2, H); ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (effects.includes('glitch')) {
      const seed = Math.floor(t * 12);
      const rnd = (n) => { const x = Math.sin(seed * 91.7 + n * 12.9898) * 43758.5453; return x - Math.floor(x); };
      if (rnd(0) > 0.55) for (let i = 0; i < 3; i++) {
        const y = rnd(i + 1) * H; const hh = H * (0.02 + rnd(i + 4) * 0.08); const dx = (rnd(i + 7) - 0.5) * W * 0.12;
        ctx.drawImage(src, 0, y, W, hh, dx, y, W, hh);
      }
    }
    if (effects.includes('vhs')) {
      ctx.globalAlpha = 0.25; ctx.globalCompositeOperation = 'screen'; ctx.drawImage(src, W * 0.004, 0); ctx.drawImage(src, -W * 0.004, 0);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(0,0,0,.10)';
      const step = Math.max(3, Math.round(H / 140));
      for (let y = 0; y < H; y += step * 2) ctx.fillRect(0, y, W, step);
    }
    if (effects.includes('film')) {
      ctx.fillStyle = 'rgba(255,255,255,.06)';
      const seed = Math.floor(t * 24);
      for (let i = 0; i < 70; i++) {
        const x = (Math.sin(seed * 7.1 + i * 3.7) * 0.5 + 0.5) * W; const y = (Math.sin(seed * 5.3 + i * 9.1) * 0.5 + 0.5) * H;
        ctx.fillRect(x, y, 1.5, 1.5);
      }
    }
    if (effects.includes('vignette')) {
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) / 2);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.7)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
  }

  // ----- аудио -----
  syncAudio(t) {
    const p = this.project; if (!p) return;
    const seen = new Set();
    const total = this.duration;
    for (const a of p.audio) {
      const asset = getAsset(a.assetId); if (!asset) continue;
      seen.add(a.id);
      let e = this.auds.get(a.id);
      const url = assetPlayUrl(asset);
      if (e && e.url !== url) { this.killMedia(e.el); this.auds.delete(a.id); e = null; }
      if (!e) {
        const el = new Audio(); el.preload = 'auto'; el.src = url;
        e = { el, url }; this.auds.set(a.id, e);
      }
      const el = e.el;
      const dur = a.duration == null ? Math.max(0, total - a.start) : a.duration;
      const pos = t - a.start;
      if (pos < 0 || pos >= dur) { if (!el.paused) el.pause(); continue; }
      let g = a.volume;
      if (a.fadeIn > 0) g *= Math.min(1, pos / a.fadeIn);
      if (a.fadeOut > 0) g *= Math.min(1, (dur - pos) / a.fadeOut);
      el.volume = clamp(g, 0, 1);
      const adur = asset.duration || (Number.isFinite(el.duration) ? el.duration : 0);
      const avail = Math.max(0.1, adur - a.in);
      if (!a.loop && adur > 0 && pos >= avail) { if (!el.paused) el.pause(); continue; }
      const tp = a.in + (a.loop && adur > 0 ? pos % avail : pos);
      if (this.playing) {
        let drift = Math.abs(el.currentTime - tp);
        if (a.loop && adur > 0) drift = Math.min(drift, Math.abs(avail - drift));
        if (drift > 0.4 && !el.seeking) el.currentTime = tp;
        if (el.paused) tryPlay(el);
      } else if (!el.paused) el.pause();
    }
    for (const [id, e] of this.auds) if (!seen.has(id)) { this.killMedia(e.el); this.auds.delete(id); }
  }
}

export const player = new Player();

// ---------- панель предпросмотра (UI) ----------
export function mountPreviewPane(root) {
  const canvas = h('canvas', { class: 'stage-canvas' });
  const stageBox = h('div', { class: 'stage-box' }, canvas);
  const stage = h('div', { class: 'stage' }, stageBox);
  const seekBar = h('input', { type: 'range', class: 'seek', min: 0, max: 1000, value: 0, 'aria-label': 'Перемотка' });
  const timeLbl = h('span', { class: 'tcode' }, '0:00.0 / 0:00.0');
  const playBtn = h('button', { class: 'ibtn play', 'aria-label': 'Воспроизвести', onclick: () => player.toggle() }, icon('play', 26));
  const prevBtn = h('button', { class: 'ibtn', 'aria-label': 'К началу сцены', onclick: () => player.seekScene(-1) }, icon('prev'));
  const nextBtn = h('button', { class: 'ibtn', 'aria-label': 'Следующая сцена', onclick: () => player.seekScene(1) }, icon('next'));
  const resBtn = h('button', { class: 'btn ghost grow res-btn', onclick: () => openPreviewRender() }, icon('wand', 18), ' Показать готовый результат');
  root.append(stage, h('div', { class: 'transport' }, seekBar, h('div', { class: 'tp-row' }, prevBtn, playBtn, nextBtn, timeLbl)), h('div', { class: 'res-row' }, resBtn));

  let seeking = false;
  seekBar.addEventListener('input', () => { seeking = true; player.seek((+seekBar.value / 1000) * player.duration); });
  seekBar.addEventListener('change', () => { seeking = false; });

  const fit = () => {
    const p = state.project;
    const aw = stage.clientWidth - 16; const ah = stage.clientHeight - 16;
    if (!p || aw <= 0 || ah <= 0) return;
    const ar = p.width / p.height;
    let w = aw; let hh = aw / ar;
    if (hh > ah) { hh = ah; w = ah * ar; }
    stageBox.style.width = `${Math.floor(w)}px`; stageBox.style.height = `${Math.floor(hh)}px`;
    player.resize(Math.floor(w), Math.floor(hh));
  };
  const ro = new ResizeObserver(fit);
  ro.observe(stage);

  player.attach(canvas);
  fit();
  let lastKey = '';
  const unsubP = on('project', () => { const k = `${state.project?.width}x${state.project?.height}`; if (k !== lastKey) { lastKey = k; fit(); } });
  lastKey = `${state.project?.width}x${state.project?.height}`;

  const unsubT = player.subscribe((t, playing, dur) => {
    timeLbl.textContent = `${fmtTime(t)} / ${fmtTime(dur)}`;
    if (!seeking) seekBar.value = dur > 0 ? Math.round((t / dur) * 1000) : 0;
    mount(playBtn, icon(playing ? 'pause' : 'play', 26));
    playBtn.setAttribute('aria-label', playing ? 'Пауза' : 'Воспроизвести');
  });
  player.notify();

  return () => { ro.disconnect(); unsubP(); unsubT(); player.detach(); };
}
