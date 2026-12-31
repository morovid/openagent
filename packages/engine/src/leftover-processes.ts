import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Processes that carry the marker, such as `NAME=value`, in their environment. macOS hides the
 * environment of its own programs, so of those only the ones OpenCode ends itself are covered.
 */
async function findMarked(marker: string): Promise<number[]> {
  // `e` adds the environment, `ww` keeps long lines. Both work on macOS and Linux.
  const { stdout } = await run("ps", ["axeww", "-o", "pid=,args="], {
    maxBuffer: 256 * 1024 * 1024,
  });
  return stdout
    .split("\n")
    .filter((line) => ` ${line} `.includes(` ${marker} `))
    .map((line) => Number.parseInt(line, 10))
    .filter((pid) => pid !== process.pid);
}

function send(pids: number[], signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // It ended in the meantime.
    }
  }
}

/** Ends processes an agent left behind, such as a server it started in the background. */
export async function endMarked(marker: string, graceMs = 2000): Promise<void> {
  const deadline = Date.now() + graceMs;
  let left = await findMarked(marker);
  send(left, "SIGTERM");
  while (left.length > 0 && Date.now() < deadline) {
    await delay(50);
    left = await findMarked(marker);
  }
  send(left, "SIGKILL");
}
