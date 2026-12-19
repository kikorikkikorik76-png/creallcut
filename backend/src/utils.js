import { spawn } from 'node:child_process';

export const safeId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(s);

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Вырезает ключи из любого текста, который уходит в лог или клиенту.
export function scrub(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) if (s && s.length > 8) out = out.split(s).join('***');
  return out.replace(/(sk-[A-Za-z0-9_-]{10,}|sk-ant-[A-Za-z0-9_-]{10,})/g, '***');
}

// Запуск процесса без shell. Возвращает { code, stdout, stderr }.
export function run(cmd, args, { onStdout, onStderr, signal, input, maxBuffer = 20e6 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { const s = d.toString(); if (stdout.length < maxBuffer) stdout += s; onStdout?.(s); });
    p.stderr.on('data', (d) => { const s = d.toString(); stderr += s; if (stderr.length > maxBuffer) stderr = stderr.slice(-maxBuffer / 2); onStderr?.(s); });
    p.on('error', reject);
    p.on('close', (code, sig) => resolve({ code, signal: sig, stdout, stderr }));
    if (signal) {
      if (signal.aborted) p.kill('SIGKILL');
      signal.addEventListener('abort', () => p.kill('SIGKILL'), { once: true });
    }
    if (input != null) p.stdin.end(input); else p.stdin.end();
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function lastLines(text, n = 6) {
  return String(text || '').trim().split('\n').slice(-n).join('\n');
}
