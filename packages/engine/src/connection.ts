import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { EngineConnection } from "@openagent/protocol";

/** Folder for the engine's own data. `OPENAGENT_HOME` overrides the default. */
export function engineHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPENAGENT_HOME || join(homedir(), ".openagent");
}

function connectionFile(home: string): string {
  return join(home, "engine.json");
}

/** Returns undefined when no engine has written a readable connection file. */
export async function readConnection(home: string): Promise<EngineConnection | undefined> {
  let text: string;
  try {
    text = await readFile(connectionFile(home), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return EngineConnection.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/**
 * Publishes the connection for local clients. The file holds the token, so only its owner may
 * read it. Linking a finished file into place means readers never see half of it, and fails when
 * another engine got there first.
 */
export async function claimConnection(
  home: string,
  connection: EngineConnection,
): Promise<boolean> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const draft = join(home, `engine.${randomUUID()}.tmp`);
  await writeFile(draft, JSON.stringify(connection), { mode: 0o600 });
  try {
    await link(draft, connectionFile(home));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await rm(draft, { force: true });
  }
}

export async function removeConnection(home: string): Promise<void> {
  await rm(connectionFile(home), { force: true });
}
