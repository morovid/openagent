import { randomBytes } from "node:crypto";
import type { EngineConnection } from "@openagent/protocol";
import { fetchStatus } from "./client.ts";
import { claimConnection, readConnection, removeConnection } from "./connection.ts";
import { RunBrowsers } from "./run-browsers.ts";
import { Runner, type RunnerOptions } from "./runner.ts";
import { buildServer } from "./server.ts";
import { RunStore } from "./store.ts";
import { fakeWorkspaces, stubSteps } from "./stubs.ts";
import { ChromiumProvider } from "./test-browser.ts";

export interface RunningEngine {
  connection: EngineConnection;
  store: RunStore;
  stop(): Promise<void>;
}

/** Starts the engine on a free localhost port. Only one engine may run per home folder. */
export async function startEngine(
  home: string,
  parts: Partial<Pick<RunnerOptions, "steps" | "workspaces">> = {},
): Promise<RunningEngine> {
  const previous = await readConnection(home);
  if (previous && (await isRunning(previous))) throw alreadyRunning(previous.pid);
  // Left behind by an engine that was killed.
  await removeConnection(home);

  const store = new RunStore(home);
  const token = randomBytes(32).toString("base64url");
  const browsers = new RunBrowsers({ home, store, provider: new ChromiumProvider(home) });
  const runner = new Runner({
    home,
    store,
    steps: parts.steps ?? stubSteps(),
    workspaces: parts.workspaces ?? fakeWorkspaces,
    beforeEnd: (runId) => browsers.close(runId),
  });
  const server = buildServer(token, store, runner, browsers);
  const close = async () => {
    await server.close();
    await Promise.all([runner.close(), browsers.closeAll()]);
    store.close();
  };

  let connection: EngineConnection;
  let claimed = false;
  try {
    const url = await server.listen({ host: "127.0.0.1", port: 0 });
    connection = { url, token, pid: process.pid };
    claimed = await claimConnection(home, connection);
  } finally {
    if (!claimed) await close();
  }
  if (!claimed) throw alreadyRunning((await readConnection(home))?.pid);

  // Only the engine that owns the home folder may continue its runs.
  browsers.recover();
  runner.resumeAll();

  let stopping: Promise<void> | undefined;
  return {
    connection,
    store,
    // Once only. By a second call, the connection file may belong to a newer engine.
    stop() {
      stopping ??= removeConnection(home).then(close);
      return stopping;
    },
  };
}

async function isRunning(connection: EngineConnection): Promise<boolean> {
  try {
    await fetchStatus(connection);
    return true;
  } catch {
    return false;
  }
}

function alreadyRunning(pid: number | undefined): Error {
  return new Error(`An engine is already running${pid ? ` (process ${pid})` : ""}`);
}
