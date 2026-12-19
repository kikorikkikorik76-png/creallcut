// Процедурный синтез фоновой музыки (без внешних файлов): аккорды + бас + ритм.
import fs from 'node:fs';
import path from 'node:path';
import { dirs, config } from './config.js';
import { run } from './utils.js';
import { registerFile, newUploadName } from './assets.js';

const SR = 32000;
const STYLES = {
  chill:  { bpm: 78,  prog: [[0, 3, 7, 10], [5, 8, 12, 15], [3, 7, 10, 14], [7, 10, 14, 17]], root: 57, wave: 'sine', drums: 'soft', bass: 1 },
  epic:   { bpm: 100, prog: [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]], root: 50, wave: 'saw', drums: 'big', bass: 1 },
  retro:  { bpm: 112, prog: [[0, 4, 7], [5, 9, 12], [7, 11, 14], [5, 9, 12]], root: 57, wave: 'square', drums: 'four', bass: 2 },
  upbeat: { bpm: 124, prog: [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]], root: 60, wave: 'tri', drums: 'four', bass: 2 },
  dark:   { bpm: 90,  prog: [[0, 3, 7], [-2, 2, 5], [-4, 0, 3], [-5, -2, 2]], root: 45, wave: 'saw', drums: 'soft', bass: 1 },
  happy:  { bpm: 118, prog: [[0, 4, 7], [5, 9, 12], [7, 11, 14], [0, 4, 7]], root: 60, wave: 'tri', drums: 'four', bass: 2 },
};
export const MUSIC_STYLES = Object.keys(STYLES);

const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
function osc(kind, ph) {
  const x = ph - Math.floor(ph);
  switch (kind) {
    case 'saw': return 2 * x - 1;
    case 'square': return x < 0.5 ? 0.6 : -0.6;
    case 'tri': return 4 * Math.abs(x - 0.5) - 1;
    default: return Math.sin(2 * Math.PI * x);
  }
}

export function synthMusic(style, seconds, bpmOverride) {
  const st = STYLES[style] || STYLES.chill;
  const bpm = bpmOverride || st.bpm;
  const beat = 60 / bpm;
  const bar = beat * 4;
  const n = Math.floor(seconds * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  let seed = 1234567;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
  const bars = Math.ceil(seconds / bar);
  for (let b = 0; b < bars; b++) {
    const chord = st.prog[b % st.prog.length];
    const t0 = b * bar;
    // пэд-аккорд
    for (let ci = 0; ci < chord.length; ci++) {
      const f = mtof(st.root + 12 + chord[ci]);
      const i0 = Math.floor(t0 * SR), len = Math.floor(bar * SR);
      const pan = (ci / Math.max(1, chord.length - 1)) * 0.6 + 0.2;
      for (let i = 0; i < len && i0 + i < n; i++) {
        const t = i / SR;
        const env = Math.min(1, t / 0.08) * Math.min(1, (bar - t) / 0.25);
        const v = (osc(st.wave, f * t) + 0.5 * osc(st.wave, f * 1.004 * t)) * 0.06 * env;
        L[i0 + i] += v * (1 - pan); R[i0 + i] += v * pan;
      }
    }
    // арпеджио
    const steps = st.drums === 'soft' ? 8 : 16;
    for (let s = 0; s < steps; s++) {
      const f = mtof(st.root + 24 + chord[s % chord.length]);
      const ts = t0 + (bar / steps) * s, i0 = Math.floor(ts * SR), len = Math.floor((bar / steps) * SR * 0.9);
      for (let i = 0; i < len && i0 + i < n; i++) {
        const t = i / SR;
        const v = osc('tri', f * t) * 0.07 * Math.exp(-t * 7);
        L[i0 + i] += v * 0.7; R[i0 + i] += v;
      }
    }
    // бас
    for (let q = 0; q < 4; q++) {
      const f = mtof(st.root - 12 + chord[0]);
      const per = st.bass === 2 ? 0.5 : 1;
      for (let h = 0; h < 1 / per; h++) {
        const ts = t0 + q * beat + h * beat * per, i0 = Math.floor(ts * SR), len = Math.floor(beat * per * SR * 0.95);
        for (let i = 0; i < len && i0 + i < n; i++) {
          const t = i / SR;
          const v = osc('sine', f * t) * 0.22 * Math.min(1, t / 0.01) * Math.exp(-t * 2.2);
          L[i0 + i] += v; R[i0 + i] += v;
        }
      }
    }
    // ударные
    for (let q = 0; q < 4; q++) {
      const ts = t0 + q * beat, i0 = Math.floor(ts * SR);
      const kick = st.drums !== 'soft' || q % 2 === 0;
      if (kick) {
        const len = Math.floor(0.25 * SR);
        let ph = 0;
        for (let i = 0; i < len && i0 + i < n; i++) {
          const t = i / SR; ph += (110 * Math.exp(-t * 18) + 42) / SR;
          const v = Math.sin(2 * Math.PI * ph) * Math.exp(-t * 11) * (st.drums === 'big' ? 0.55 : 0.4);
          L[i0 + i] += v; R[i0 + i] += v;
        }
      }
      if (q % 2 === 1) { // снейр
        const len = Math.floor(0.18 * SR);
        for (let i = 0; i < len && i0 + i < n; i++) {
          const t = i / SR; const v = (rnd() * 0.6 + Math.sin(2 * Math.PI * 190 * t) * 0.3) * Math.exp(-t * 20) * 0.22;
          L[i0 + i] += v; R[i0 + i] += v;
        }
      }
      if (st.drums !== 'soft') { // хэт на восьмых
        for (let h = 0; h < 2; h++) {
          const j0 = Math.floor((ts + h * beat / 2) * SR), len = Math.floor(0.04 * SR);
          for (let i = 0; i < len && j0 + i < n; i++) {
            const t = i / SR; const v = rnd() * 0.07 * Math.exp(-t * 90);
            L[j0 + i] += v; R[j0 + i] += v;
          }
        }
      }
    }
  }
  // простая реверберация (комб-фильтры) + нормализация + фейды краёв
  for (const ch of [L, R]) {
    for (const [d, g] of [[0.047, 0.28], [0.071, 0.22], [0.103, 0.16]]) {
      const ds = Math.floor(d * SR);
      for (let i = ds; i < n; i++) ch[i] += ch[i - ds] * g * 0.5;
    }
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const gain = peak > 0 ? 0.85 / peak : 1;
  const fade = Math.floor(0.05 * SR);
  const buf = Buffer.alloc(n * 4 + 44);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const e = Math.min(1, i / fade, (n - i) / fade);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(L[i] * gain * e * 32767))), 44 + i * 4);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(R[i] * gain * e * 32767))), 46 + i * 4);
  }
  return buf;
}

export async function generateMusicAsset({ style = 'chill', duration = 30, bpm }) {
  if (!STYLES[style]) throw new Error(`Неизвестный стиль музыки. Доступно: ${MUSIC_STYLES.join(', ')}`);
  const sec = Math.max(5, Math.min(300, Number(duration) || 30));
  const wav = path.join(dirs.tmp, `m_${Date.now()}.wav`);
  fs.writeFileSync(wav, synthMusic(style, sec, bpm ? Number(bpm) : undefined));
  const file = newUploadName('.m4a');
  const r = await run(config.ffmpeg, ['-y', '-v', 'error', '-i', wav, '-c:a', 'aac', '-b:a', '160k', path.join(dirs.uploads, file)]);
  fs.rmSync(wav, { force: true });
  if (r.code !== 0) throw new Error('Не удалось закодировать музыку');
  const labels = { chill: 'Чилл', epic: 'Эпик', retro: 'Ретро', upbeat: 'Бодрая', dark: 'Тёмная', happy: 'Весёлая' };
  return registerFile({ file, name: `Музыка — ${labels[style]} (${Math.round(sec)} с).m4a`, kind: 'audio' });
}
