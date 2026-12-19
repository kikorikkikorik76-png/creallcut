// Копирует ../frontend в ./www (то, что упаковывается в APK).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../../frontend');
const dst = path.resolve(here, '../www');
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true, filter: (p) => !/icon-(original|source|foreground|background)/.test(p) });
console.log('frontend → www готово');
