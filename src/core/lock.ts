import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface LockOptions {
  timeoutMs?: number; // how long to wait for another process to finish (default 5 s)
  staleMs?: number; // a lock older than this is assumed to belong to a process that died (default 30 s)
}

const held = new Set<string>();

/** Waits without spinning the CPU. */
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Where the lock of a file lives. */
export const lockFileFor = (file: string): string =>
  path.join(os.tmpdir(), `hourlog-${createHash('sha1').update(path.resolve(file)).digest('hex').slice(0, 16)}.lock`);

/**
 * Runs `fn` while holding an exclusive lock on `file`, so that two processes (the extension and an agent's
 * CLI, or two agents) do not modify the same CSV at once and lose each other's changes. The lock file lives in
 * the OS temp folder, keyed by the absolute path, so it never ends up in the project or in Git. It is
 * re-entrant inside one process, and a lock left by a process that died is discarded after `staleMs`.
 */
export function withFileLock<T>(file: string, fn: () => T, options: LockOptions = {}): T {
  const { timeoutMs = 5000, staleMs = 30000 } = options;
  const key = path.resolve(file);
  if (held.has(key)) return fn();

  const lock = lockFileFor(file);
  const deadline = Date.now() + timeoutMs;
  let fd: number | undefined;
  for (;;) {
    try {
      fd = fs.openSync(lock, 'wx');
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs > staleMs) {
        fs.unlinkSync(lock); // left by a process that died
        continue;
      }
    } catch {
      continue; // it was released in between: try again right away
    }
    if (Date.now() > deadline) {
      throw new Error(`${path.basename(file)} is being modified by another process; try again in a moment.`);
    }
    sleep(20);
  }
  held.add(key);
  try {
    return fn();
  } finally {
    held.delete(key);
    fs.closeSync(fd);
    try {
      fs.unlinkSync(lock);
    } catch {
      // already gone
    }
  }
}
