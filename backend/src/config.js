import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
export const BACKEND_DIR = path.resolve(here, '..');
dotenv.config({ path: path.join(BACKEND_DIR, '.env') });

const env = process.env;
export const config = {
  port: Number(env.PORT) || 8787,
  dataDir: path.resolve(env.DATA_DIR || path.join(BACKEND_DIR, 'data')),
  accessToken: env.ACCESS_TOKEN || '',
  anthropicKey: env.ANTHROPIC_API_KEY || '',
  openaiKey: env.OPENAI_API_KEY || '',
  anthropicBase: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
  openaiBase: (env.OPENAI_BASE_URL || 'https://api.openai.com').replace(/\/$/, ''),
  maxUploadMb: Number(env.MAX_UPLOAD_MB) || 2048,
  corsOrigins: (env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean),
  ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
  ffprobe: env.FFPROBE_PATH || 'ffprobe',
  frontendDir: path.resolve(BACKEND_DIR, '..', 'frontend'),
  renderTtlHours: 48,
};

export const dirs = {
  uploads: path.join(config.dataDir, 'uploads'),
  meta: path.join(config.dataDir, 'meta'),
  thumbs: path.join(config.dataDir, 'thumbs'),
  proxy: path.join(config.dataDir, 'proxy'),
  renders: path.join(config.dataDir, 'renders'),
  tmp: path.join(config.dataDir, 'tmp'),
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

// Шрифты с кириллицей. Первый найденный путь выигрывает.
const FONT_CANDIDATES = {
  sans: ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu/DejaVuSans.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf'],
  sansBold: ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf'],
  serif: ['/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf', '/usr/share/fonts/dejavu/DejaVuSerif.ttf'],
  serifBold: ['/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSerif-Bold.ttf'],
  mono: ['/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', '/usr/share/fonts/dejavu/DejaVuSansMono.ttf'],
  monoBold: ['/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSansMono-Bold.ttf'],
};
const firstExisting = (list) => list.find((p) => fs.existsSync(p)) || null;
const fallback = firstExisting([...FONT_CANDIDATES.sans, ...FONT_CANDIDATES.sansBold]);
export function fontPath(font, bold) {
  const key = font === 'serif' ? 'serif' : font === 'mono' ? 'mono' : 'sans';
  const useBold = bold || font === 'display';
  return firstExisting(FONT_CANDIDATES[useBold ? `${key}Bold` : key]) || firstExisting(FONT_CANDIDATES[key]) || fallback;
}
