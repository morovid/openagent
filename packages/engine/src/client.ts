import {
  type CreateRun,
  type EngineConnection,
  EngineStatus,
  ErrorResponse,
  Event,
  Run,
} from "@openagent/protocol";
import { z } from "zod";

type Connection = Pick<EngineConnection, "url" | "token">;

async function call(connection: Connection, path: string, init: RequestInit = {}) {
  const response = await fetch(new URL(path, connection.url), {
    ...init,
    headers: { ...init.headers, authorization: `Bearer ${connection.token}` },
  });
  if (!response.ok) {
    const parsed = ErrorResponse.safeParse(await response.json().catch(() => undefined));
    throw new Error(parsed.success ? parsed.data.error : `Engine answered ${response.status}`);
  }
  return response;
}

/** Asks a running engine for its status. Throws when it is unreachable or refuses. */
export async function fetchStatus(connection: Connection): Promise<EngineStatus> {
  const response = await call(connection, "/status", { signal: AbortSignal.timeout(5_000) });
  return EngineStatus.parse(await response.json());
}

export async function createRun(connection: Connection, details: CreateRun): Promise<Run> {
  const response = await call(connection, "/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(details),
  });
  return Run.parse(await response.json());
}

export async function fetchRun(connection: Connection, id: string): Promise<Run> {
  const response = await call(connection, `/runs/${encodeURIComponent(id)}`);
  return Run.parse(await response.json());
}

export async function fetchRuns(connection: Connection): Promise<Run[]> {
  return z.array(Run).parse(await (await call(connection, "/runs")).json());
}

export interface FollowOptions {
  /** The `seq` of the last event already seen. Missing means from the beginning. */
  after?: number;
  runId?: string;
  signal?: AbortSignal;
}

/** Yields saved events and then new ones, until the signal aborts or the engine goes away. */
export async function* followEvents(
  connection: Connection,
  { after = 0, runId, signal }: FollowOptions = {},
): AsyncGenerator<Event> {
  const query = new URLSearchParams({ after: String(after) });
  if (runId !== undefined) query.set("run", runId);
  const response = await call(connection, `/events?${query}`, signal ? { signal } : {});
  if (!response.body) return;

  let buffer = "";
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const messages = (buffer + chunk).split("\n\n");
    buffer = messages.pop() ?? "";
    for (const message of messages) {
      const data = message.split("\n").find((line) => line.startsWith("data: "));
      if (data) yield Event.parse(JSON.parse(data.slice("data: ".length)));
    }
  }
}
