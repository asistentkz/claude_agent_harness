// Запуск внешней команды без оболочки: { code, stdout, stderr, error, timedOut }.
import { spawn } from 'node:child_process';

export const DEFAULT_TIMEOUT = 10 * 60_000;

export function exec(cmd, args = [], { cwd, env, timeoutMs = DEFAULT_TIMEOUT, input } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: { ...process.env, ...(env ?? {}) }, windowsHide: true });
    } catch (error) {
      resolve({ code: null, stdout, stderr, error });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout?.on('data', (d) => (stdout += d));
    child.stderr?.on('data', (d) => (stderr += d));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr, error });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
    if (input !== undefined) child.stdin?.end(input);
    else child.stdin?.end();
  });
}

const NOT_FOUND = /command not found|не является внутренней|is not recognized as an internal|No such file or directory.*exec/i;

/** Инструмента нет: ENOENT или текст оболочки. */
export function isMissingTool(r) {
  return r?.error?.code === 'ENOENT' || r?.code === 127 || r?.code === 9009 || NOT_FOUND.test(r?.stderr ?? '');
}
