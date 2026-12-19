// Рендер проекта creallcut в MP4 через FFmpeg.
// 1) каждая сцена рендерится в отдельный сегмент (фон + слои + текст + эффекты + звук),
// 2) сегменты склеиваются xfade/acrossfade, поверх идут эффекты проекта, субтитры и музыка.
import fs from 'node:fs';
import path from 'node:path';
import { config, dirs, fontPath } from './config.js';
import { run, lastLines } from './utils.js';
import { loadAsset, assetFile } from './assets.js';
import {
  normalizeProject, sceneStarts, totalDuration, transitionOverlap, layerDuration, BG_THEMES, TRANSITIONS,
} from '../../frontend/js/schema.js';

const XFADE_OK = new Set(TRANSITIONS.filter((t) => t !== 'none'));
const SR = 48000;

const f3 = (n) => Number(n).toFixed(3);
const hex = (c) => '0x' + String(c).replace('#', '').replace(/^(.)(.)(.)$/, '$1$1$2$2$3$3');
// Значение опции, безопасное внутри filtergraph: оборачиваем в '…' и экранируем спецсимволы.
const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

// ---------- Анимации (те же формулы, что layerAnimState в schema.js) ----------
const clip01 = (e) => `min(1,max(0,${e}))`;
const ease = (p) => `(1-pow(1-${clip01(p)},3))`;

// Возвращает выражения (в терминах t — время СЦЕНЫ) для alpha/dx/dy/scale-плавности
export function animExprs(layer, scene) {
  const dur = layerDuration(layer, scene);
  const S = layer.start;
  const d = Math.min(layer.anim.duration, dur / 2);
  const parts = { alpha: [], dx: [], dy: [] };
  const add = (kind, p, dir) => {
    const e = ease(p);
    if (kind === 'none') return;
    parts.alpha.push(e);
    if (kind === 'slideUp') parts.dy.push(`${dir}*(1-${e})*0.12`);
    if (kind === 'slideDown') parts.dy.push(`-${dir}*(1-${e})*0.12`);
    if (kind === 'slideLeft') parts.dx.push(`${dir}*(1-${e})*0.12`);
    if (kind === 'slideRight') parts.dx.push(`-${dir}*(1-${e})*0.12`);
  };
  if (d > 0) {
    add(layer.anim.in, `(t-${f3(S)})/${f3(d)}`, 1);
    add(layer.anim.out, `(${f3(S + dur)}-t)/${f3(d)}`, -1);
  }
  const prod = (arr) => (arr.length ? arr.join('*') : '1');
  const sum = (arr) => (arr.length ? arr.join('+') : '0');
  return { alpha: `(${layer.opacity}*${prod(parts.alpha)})`, dx: sum(parts.dx), dy: sum(parts.dy), hasAnim: parts.alpha.length > 0, d, dur };
}

// ---------- Перенос текста ----------
export function wrapText(text, maxWidthPx, fontPx) {
  const glyph = fontPx * 0.58;
  const maxChars = Math.max(3, Math.floor(maxWidthPx / glyph));
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) line = word;
      else if ((line + ' ' + word).length <= maxChars) line += ' ' + word;
      else { out.push(line); line = word; }
      while (line.length > maxChars) { out.push(line.slice(0, maxChars)); line = line.slice(maxChars); }
    }
    out.push(line);
  }
  return out.join('\n');
}

// ---------- Эффекты ----------
export function effectFilters(effects, W, H) {
  const f = [];
  for (const e of effects) {
    switch (e) {
      case 'vhs':
        f.push('rgbashift=rh=-4:bh=4:gv=1', 'noise=alls=18:allf=t', 'gblur=sigma=0.8:steps=1',
          'curves=preset=medium_contrast', `drawgrid=w=iw:h=4:t=1:c=black@0.18`, 'eq=saturation=1.25');
        break;
      case 'glitch':
        f.push("rgbashift=rh='if(lt(mod(t,1.7),0.12),18,0)':bh='if(lt(mod(t,1.7),0.12),-18,0)'", "noise=alls=40:allf=t:enable='lt(mod(t,1.7),0.12)'");
        break;
      case 'grayscale': f.push('hue=s=0'); break;
      case 'sepia': f.push('colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131'); break;
      case 'vignette': f.push('vignette=PI/4'); break;
      case 'blur': f.push('gblur=sigma=6'); break;
      case 'sharpen': f.push('unsharp=5:5:1.2'); break;
      case 'warm': f.push('colorbalance=rs=.12:gs=.02:bs=-.12:rm=.08:bm=-.08'); break;
      case 'cool': f.push('colorbalance=rs=-.1:bs=.14:rm=-.06:bm=.1'); break;
      case 'contrast': f.push('eq=contrast=1.25:saturation=1.15'); break;
      case 'film': f.push('noise=alls=10:allf=t', 'vignette=PI/5', 'eq=contrast=1.08:saturation=0.9'); break;
      case 'mirror': f.push('hflip'); break;
      default: break;
    }
  }
  return f;
}

// ---------- Сегмент одной сцены ----------
export function buildSceneGraph(scene, P, assetOf) {
  const { width: W, height: H, fps } = P;
  const D = scene.duration;
  const inputs = []; // массив массивов аргументов -i
  const lines = [];
  let nIn = 0;
  const addInput = (args) => { inputs.push(args); return nIn++; };
  const textFiles = [];
  const audioLabels = [];

  // --- фон ---
  let bgCur = 'bg0';
  const bg = scene.bg;
  const th = bg.theme && BG_THEMES[bg.theme] ? BG_THEMES[bg.theme] : bg;
  const bgAsset = bg.type === 'asset' ? assetOf(bg.assetId) : null;
  if (bgAsset && bgAsset.kind === 'image') {
    const i = addInput(['-loop', '1', '-framerate', String(fps), '-t', f3(D), '-i', assetFile(bgAsset)]);
    const zoom = bg.kenburns
      ? `scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='min(1+0.0008*on,1.25)':d=1:s=${W}x${H}:fps=${fps}`
      : `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
    lines.push(`[${i}:v]${zoom},setsar=1,format=yuv420p[bg0]`);
  } else if (bgAsset && bgAsset.kind === 'video') {
    const i = addInput(['-stream_loop', '-1', '-t', f3(D), '-i', assetFile(bgAsset)]);
    lines.push(`[${i}:v]fps=${fps},scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,format=yuv420p[bg0]`);
  } else if (bg.type === 'color') {
    lines.push(`color=c=${hex(bg.color)}:s=${W}x${H}:r=${fps}:d=${f3(D)},format=yuv420p[bg0]`);
  } else {
    const speed = bg.animated ? 0.015 : 0.0001;
    lines.push(`gradients=s=${W}x${H}:r=${fps}:d=${f3(D)}:c0=${hex(th.color)}:c1=${hex(th.color2)}:c2=${hex(th.color3)}:c3=${hex(th.color)}:nb_colors=4:x0=0:y0=0:x1=${W}:y1=${H}:speed=${speed},format=yuv420p[bg0]`);
  }
  if (bg.blur > 0) { lines.push(`[${bgCur}]gblur=sigma=${bg.blur}[bgb]`); bgCur = 'bgb'; }
  if (bg.dim > 0) { lines.push(`[${bgCur}]drawbox=x=0:y=0:w=iw:h=ih:color=black@${bg.dim}:t=fill[bgd]`); bgCur = 'bgd'; }

  let cur = bgCur;
  let k = 0;
  const next = (n = 'v') => `${n}${k++}`;

  // --- слои ---
  for (const layer of scene.layers) {
    const dur = layerDuration(layer, scene);
    const S = layer.start;
    const bx = Math.round(layer.x * W), by = Math.round(layer.y * H);
    const bw = Math.max(2, Math.round(layer.w * W)), bh = Math.max(2, Math.round(layer.h * H));
    const an = animExprs(layer, scene);

    if (layer.type === 'text') {
      if (!String(layer.text).trim()) continue;
      let fpx = Math.max(8, Math.round(layer.fontSize * H));
      let wrapped = wrapText(layer.text, bw * 0.96, fpx);
      // автоподбор: если текст не помещается в бокс по высоте — уменьшаем шрифт (но не меньше 45% от заданного)
      const minPx = Math.max(8, Math.round(fpx * 0.45));
      while (fpx > minPx && wrapped.split('\n').length * fpx * 1.2 > bh * 1.02) {
        fpx = Math.max(minPx, Math.floor(fpx * 0.92));
        wrapped = wrapText(layer.text, bw * 0.96, fpx);
      }
      const tf = path.join(dirs.tmp, `t_${Math.random().toString(36).slice(2)}.txt`);
      fs.writeFileSync(tf, wrapped, 'utf8');
      textFiles.push(tf);
      const fp = fontPath(layer.font, layer.bold);
      const xBase = layer.align === 'left' ? `${bx}` : layer.align === 'right' ? `${bx}+${bw}-text_w` : `${bx}+(${bw}-text_w)/2`;
      const yBase = layer.valign === 'top' ? `${by}` : layer.valign === 'bottom' ? `${by}+${bh}-text_h` : `${by}+(${bh}-text_h)/2`;
      const o = [
        `fontfile=${q(fp)}`, `textfile=${q(tf)}`, `fontsize=${fpx}`, `fontcolor=${hex(layer.color)}`,
        `x=${q(`${xBase}+(${an.dx})*${W}`)}`, `y=${q(`${yBase}+(${an.dy})*${H}`)}`,
        `alpha=${q(an.alpha)}`, `enable=${q(`between(t,${f3(S)},${f3(S + dur)})`)}`,
        `line_spacing=${Math.round(fpx * 0.12)}`,
      ];
      if (layer.stroke > 0) o.push(`borderw=${Math.max(1, Math.round(layer.stroke * fpx))}`, `bordercolor=${hex(layer.strokeColor)}`);
      if (layer.shadow) o.push(`shadowx=${Math.max(1, Math.round(fpx * 0.05))}`, `shadowy=${Math.max(1, Math.round(fpx * 0.05))}`, 'shadowcolor=black@0.6');
      if (layer.bg) o.push('box=1', `boxcolor=${hex(layer.bg)}@${layer.bgOpacity}`, `boxborderw=${Math.round(fpx * 0.3)}`);
      const out = next();
      lines.push(`[${cur}]drawtext=${o.join(':')}[${out}]`);
      cur = out;
      continue;
    }

    if (layer.type === 'shape') {
      const out = next();
      lines.push(`[${cur}]drawbox=x=${bx}:y=${by}:w=${bw}:h=${bh}:color=${hex(layer.color)}@${layer.opacity}:t=fill:enable=${q(`between(t,${f3(S)},${f3(S + dur)})`)}[${out}]`);
      cur = out;
      continue;
    }

    const asset = assetOf(layer.assetId);
    if (!asset || (layer.type === 'video' && asset.kind !== 'video') || (layer.type === 'image' && asset.kind !== 'image')) {
      // Файл удалён — рисуем заглушку, а не падаем.
      const out = next();
      lines.push(`[${cur}]drawbox=x=${bx}:y=${by}:w=${bw}:h=${bh}:color=0x333344@0.8:t=fill:enable=${q(`between(t,${f3(S)},${f3(S + dur)})`)}[${out}]`);
      cur = out;
      continue;
    }

    let i, pre;
    if (layer.type === 'video') {
      const spd = layer.speed;
      const srcDur = dur * spd;
      i = addInput(['-i', assetFile(asset)]);
      pre = `[${i}:v]trim=start=${f3(layer.in)}:end=${f3(layer.in + srcDur)},setpts=(PTS-STARTPTS)/${spd}+${f3(S)}/TB,fps=${fps}`;
      if (asset.hasAudio && layer.volume > 0) {
        let a = `[${i}:a]atrim=start=${f3(layer.in)}:end=${f3(layer.in + srcDur)},asetpts=PTS-STARTPTS`;
        let r = spd;
        const chain = [];
        while (r > 2) { chain.push('atempo=2'); r /= 2; }
        while (r < 0.5) { chain.push('atempo=0.5'); r *= 2; }
        if (Math.abs(r - 1) > 1e-3) chain.push(`atempo=${r.toFixed(4)}`);
        if (chain.length) a += ',' + chain.join(',');
        const ms = Math.round(S * 1000);
        a += `,aformat=sample_rates=${SR}:channel_layouts=stereo,volume=${layer.volume},adelay=${ms}|${ms}`;
        const al = `la${audioLabels.length}`;
        lines.push(`${a}[${al}]`);
        audioLabels.push(al);
      }
    } else {
      i = addInput(['-loop', '1', '-framerate', String(fps), '-t', f3(D), '-i', assetFile(asset)]);
      pre = `[${i}:v]setpts=PTS-STARTPTS+${f3(S)}/TB`;
    }
    // вписывание в бокс
    let fit;
    if (layer.fit === 'stretch') fit = `scale=${bw}:${bh}`;
    else if (layer.fit === 'cover') fit = `scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh}`;
    else fit = `scale=${bw}:${bh}:force_original_aspect_ratio=decrease`;
    let chainStr = `${pre},${fit},setsar=1,format=yuva420p`;
    if (layer.opacity < 1 && !an.hasAnim) chainStr += `,colorchannelmixer=aa=${layer.opacity}`;
    const fadeIn = layer.anim.in !== 'none' && an.d > 0;
    const fadeOut = layer.anim.out !== 'none' && an.d > 0;
    if (fadeIn) chainStr += `,fade=t=in:st=${f3(S)}:d=${f3(an.d)}:alpha=1`;
    if (fadeOut) chainStr += `,fade=t=out:st=${f3(S + dur - an.d)}:d=${f3(an.d)}:alpha=1`;
    if (an.hasAnim && layer.opacity < 1) chainStr += `,colorchannelmixer=aa=${layer.opacity}`;
    const lab = `ly${k}`;
    lines.push(`${chainStr}[${lab}]`);
    const out = next();
    const ox = `${bx}+(${an.dx})*${W}+(${bw}-w)/2`;
    const oy = `${by}+(${an.dy})*${H}+(${bh}-h)/2`;
    lines.push(`[${cur}][${lab}]overlay=x=${q(ox)}:y=${q(oy)}:eof_action=pass:enable=${q(`between(t,${f3(S)},${f3(S + dur)})`)}:format=auto[${out}]`);
    cur = out;
  }

  // --- эффекты сцены ---
  const eff = effectFilters(scene.effects, W, H);
  lines.push(`[${cur}]${[...eff, `fps=${fps}`, 'format=yuv420p'].join(',')}[vout]`);

  // --- звук сцены ---
  lines.push(`anullsrc=r=${SR}:cl=stereo,atrim=0:${f3(D)},asetpts=PTS-STARTPTS[abase]`);
  if (audioLabels.length) {
    lines.push(`[abase]${audioLabels.map((l) => `[${l}]`).join('')}amix=inputs=${audioLabels.length + 1}:duration=first:normalize=0:dropout_transition=0[aout]`);
  } else lines.push('[abase]anull[aout]');

  return { inputs, graph: lines.join(';\n'), textFiles };
}

// ---------- Запуск ffmpeg с прогрессом ----------
async function runFfmpeg(args, { totalSec, onProgress, signal }) {
  let buf = '';
  const r = await run(config.ffmpeg, ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args], {
    signal,
    onStdout: (s) => {
      buf += s;
      const m = [...buf.matchAll(/out_time_(?:us|ms)=(\d+)/g)].pop();
      if (m) onProgress?.(Math.min(1, Number(m[1]) / 1e6 / Math.max(0.1, totalSec)));
      if (buf.length > 4000) buf = buf.slice(-1000);
    },
  });
  if (signal?.aborted) throw new Error('Отменено');
  if (r.code !== 0) throw new Error(`FFmpeg завершился с ошибкой:\n${lastLines(r.stderr, 8)}`);
}

function previewSize(W, H, maxSide = 480) {
  const s = Math.min(1, maxSide / Math.max(W, H));
  const ev = (n) => Math.max(2, Math.round((n * s) / 2) * 2);
  return { width: ev(W), height: ev(H) };
}

export async function renderProject(rawProject, quality, { onProgress, signal, jobId }) {
  const P0 = normalizeProject(rawProject);
  if (!P0.scenes.length) throw new Error('В проекте нет сцен — нечего рендерить');
  const P = quality === 'preview' ? { ...P0, ...previewSize(P0.width, P0.height) } : P0;
  const fast = quality === 'preview';
  const work = path.join(dirs.tmp, `r_${jobId}`);
  fs.mkdirSync(work, { recursive: true });
  const cleanup = [];
  const cache = new Map();
  const assetOf = (id) => {
    if (!id) return null;
    if (!cache.has(id)) { const m = loadAsset(id); cache.set(id, m && fs.existsSync(assetFile(m)) ? m : null); }
    return cache.get(id);
  };
  try {
    const total = totalDuration(P);
    const starts = sceneStarts(P);
    const wSeg = P.scenes.reduce((a, s) => a + s.duration, 0);
    let done = 0;
    const segs = [];

    // 1) сегменты
    for (let si = 0; si < P.scenes.length; si++) {
      const scene = P.scenes[si];
      const { inputs, graph, textFiles } = buildSceneGraph(scene, P, assetOf);
      cleanup.push(...textFiles);
      const gf = path.join(work, `g${si}.txt`);
      fs.writeFileSync(gf, graph, 'utf8');
      const out = path.join(work, `seg${si}.mp4`);
      const args = ['-y'];
      for (const a of inputs) args.push(...a);
      args.push('-filter_complex_script', gf, '-map', '[vout]', '-map', '[aout]', '-t', f3(scene.duration),
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', fast ? '26' : '16', '-pix_fmt', 'yuv420p', '-r', String(P.fps),
        '-c:a', 'aac', '-b:a', '192k', '-ar', String(SR), '-ac', '2', out);
      const base = done;
      await runFfmpeg(args, { totalSec: scene.duration, signal, onProgress: (p) => onProgress?.(0.85 * (base + p * scene.duration) / wSeg, `Сцена ${si + 1} из ${P.scenes.length}`) });
      done += scene.duration;
      segs.push(out);
    }

    // 2) финал: склейка, эффекты проекта, субтитры, музыка
    const final = path.join(dirs.renders, `${jobId}.mp4`);
    const args = ['-y'];
    for (const s of segs) args.push('-i', s);
    const L = [];
    let vcur = '0:v', acur = '0:a';
    for (let i = 0; i < segs.length - 1; i++) {
      const sc = P.scenes[i];
      const ov = transitionOverlap(sc, P.scenes[i + 1]);
      const none = ov <= 0 || sc.transition.type === 'none';
      const type = XFADE_OK.has(sc.transition.type) ? sc.transition.type : 'fade';
      const d = none ? 0.001 : ov;
      const off = Math.max(0, starts[i + 1] - (none ? 0.001 : 0));
      L.push(`[${vcur}][${i + 1}:v]xfade=transition=${type}:duration=${f3(d)}:offset=${f3(off)}[vx${i}]`);
      L.push(`[${acur}][${i + 1}:a]acrossfade=d=${none ? '0.01' : f3(ov)}:c1=tri:c2=tri[ax${i}]`);
      vcur = `vx${i}`; acur = `ax${i}`;
    }
    const post = effectFilters(P.effects, P.width, P.height);
    // субтитры
    const st = P.subtitles.style;
    const fpxSub = Math.max(10, Math.round(st.fontSize * P.height));
    for (const c of P.subtitles.cues) {
      const tf = path.join(work, `s_${Math.random().toString(36).slice(2)}.txt`);
      fs.writeFileSync(tf, wrapText(c.text, P.width * 0.9, fpxSub), 'utf8');
      const o = [`fontfile=${q(fontPath('sans', true))}`, `textfile=${q(tf)}`, `fontsize=${fpxSub}`, `fontcolor=${hex(st.color)}`,
        `x=(w-text_w)/2`, `y=${q(`${Math.round(st.y * P.height)}-text_h/2`)}`, `borderw=${Math.max(1, Math.round(fpxSub * 0.08))}`, 'bordercolor=black',
        `enable=${q(`between(t,${f3(c.start)},${f3(c.end)})`)}`];
      if (st.box) o.push('box=1', 'boxcolor=black@0.45', `boxborderw=${Math.round(fpxSub * 0.25)}`);
      post.push(`drawtext=${o.join(':')}`);
    }
    L.push(`[${vcur}]${[...post, `fps=${P.fps}`, 'format=yuv420p'].join(',')}[vfin]`);

    // музыка
    let nIn = segs.length;
    const mus = [];
    for (const a of P.audio) {
      const as = assetOf(a.assetId);
      if (!as || as.kind === 'image') continue;
      const dur = a.duration ?? Math.max(0.1, total - a.start);
      if (a.start >= total) continue;
      args.push(...(a.loop ? ['-stream_loop', '-1'] : []), '-i', assetFile(as));
      const ms = Math.round(a.start * 1000);
      const fo = Math.min(a.fadeOut, dur / 2), fi = Math.min(a.fadeIn, dur / 2);
      let f = `[${nIn}:a]atrim=start=${f3(a.in)}:end=${f3(a.in + dur)},asetpts=PTS-STARTPTS,aformat=sample_rates=${SR}:channel_layouts=stereo,volume=${a.volume}`;
      if (fi > 0) f += `,afade=t=in:st=0:d=${f3(fi)}`;
      if (fo > 0) f += `,afade=t=out:st=${f3(Math.max(0, dur - fo))}:d=${f3(fo)}`;
      f += `,adelay=${ms}|${ms}[m${mus.length}]`;
      L.push(f);
      mus.push(`m${mus.length}`);
      nIn++;
    }
    if (mus.length) {
      L.push(`[${acur}]${mus.map((m) => `[${m}]`).join('')}amix=inputs=${mus.length + 1}:duration=first:normalize=0:dropout_transition=0,alimiter=limit=0.95[afin]`);
    } else L.push(`[${acur}]anull[afin]`);

    const gf = path.join(work, 'final.txt');
    fs.writeFileSync(gf, L.join(';\n'), 'utf8');
    args.push('-filter_complex_script', gf, '-map', '[vfin]', '-map', '[afin]', '-t', f3(total),
      '-c:v', 'libx264', '-preset', fast ? 'veryfast' : 'medium', '-crf', fast ? '28' : '19', '-pix_fmt', 'yuv420p', '-r', String(P.fps),
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', final);
    await runFfmpeg(args, { totalSec: total, signal, onProgress: (p) => onProgress?.(0.85 + 0.15 * p, 'Финальная сборка') });
    return { file: final, url: `/renders/${jobId}.mp4`, durationSec: total };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    for (const f of cleanup) fs.rmSync(f, { force: true });
  }
}
