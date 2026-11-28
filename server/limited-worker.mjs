import { spawn, fork } from 'node:child_process';
import { RESOURCE_LIMITS } from './resource-policy.mjs';

// Bash's file-size unit is 1024 bytes on macOS and Linux. exec preserves the
// process group and the kernel limit in Node, FFmpeg and Python descendants.
export function limitedWorker(script, { cwd, heap = 768, maxFileBytes = RESOURCE_LIMITS.outputBytes } = {}) {
  const options = { cwd, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], detached: process.platform !== 'win32' };
  if (process.platform === 'win32') return fork(script, [], { ...options, execArgv: [`--max-old-space-size=${heap}`] });
  return spawn('/bin/bash', ['--noprofile', '--norc', '-c',
    'ulimit -c 0; ulimit -f "$1" || exit 125; shift; exec "$@"', 'hantrans-worker',
    String(Math.floor(maxFileBytes / 1024)), process.execPath, `--max-old-space-size=${heap}`, script], options);
}
