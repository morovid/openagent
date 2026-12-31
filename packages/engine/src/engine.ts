import { randomBytes } from "node:crypto";
import type { EngineConnection } from "@openagent/protocol";
import { fetchStatus } from "./client.ts";
import { claimConnection, readConnection, removeConnection } from "./connection.ts";
import { buildServer } from "./server.ts";

export interface RunningEngine {
  connection: EngineConnection;
  stop(): Promise<void>;
}

/** Starts the engine on a free localhost port. Only one engine may run per home folder. */
export async function startEngine(home: string): Promise<RunningEngine> {
  const previous = await readConnection(home);
  if (previous && (await isRunning(previous))) throw alreadyRunning(previous.pid);
  // Left behind by an engine that was killed.
  await removeConnection(home);

  const token = randomBytes(32).toString("base64url");
  const server = buildServer(token);
  const url = await server.listen({ host: "127.0.0.1", port: 0 });
  const connection: EngineConnection = { url, token, pid: process.pid };

  let claimed = false;
  try {
    claimed = await claimConnection(home, connection);
  } finally {
    if (!claimed) await server.close();
  }
  if (!claimed) throw alreadyRunning((await readConnection(home))?.pid);

  return {
    connection,
    async stop() {
      await removeConnection(home);
      await server.close();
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
