// SIGTERM handling: never kill the process in the middle of a git push or a sharp encode.
// The unit gives us TimeoutStopSec=45, so we wait up to 40 s for the in-flight job and then
// exit; a job that is still running after that is genuinely wedged and systemd would have
// SIGKILLed us anyway.
import fs from 'node:fs';
import path from 'node:path';

export const STOP_GRACE_MS = 40000;

/**
 * How many processes of this service the kernel has killed for memory since it started (cgroup v2, `oom_kill` in
 * memory.events); 0 where that cannot be read. systemd's SIGTERM looks the same whoever wants the stop: this tells a
 * stop by hand from the one that follows such a kill in a unit without OOMPolicy=continue.
 */
export function memoryKills({ read = (file) => fs.readFileSync(file, 'utf8') } = {}) {
  try {
    const [, group] = /^0::(.*)$/m.exec(read('/proc/self/cgroup'));
    return Number(/^oom_kill (\d+)$/m.exec(read(path.join('/sys/fs/cgroup', group, 'memory.events')))[1]);
  } catch { return 0; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {() => boolean} isBusy
 * @returns {Promise<boolean>} true when the worker went idle before the deadline
 */
export async function waitForIdle(isBusy, { timeoutMs = STOP_GRACE_MS, pollMs = 250, sleepImpl = sleep, now = () => Date.now() } = {}) {
  const deadline = now() + timeoutMs;
  while (isBusy() && now() < deadline) await sleepImpl(pollMs);
  return !isBusy();
}
