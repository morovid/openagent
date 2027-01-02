import {
  type Answer,
  type BrowserAction,
  type BrowserInput,
  BrowserView,
  type CreateRun,
  type EngineConnection,
  EngineStatus,
  ErrorResponse,
  Event,
  Run,
  type SiteDecision,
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

async function send(connection: Connection, path: string, body: unknown): Promise<Response> {
  return call(connection, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function post(connection: Connection, path: string, body: unknown = {}): Promise<Run> {
  return Run.parse(await (await send(connection, path, body)).json());
}

const runPath = (id: string) => `/runs/${encodeURIComponent(id)}`;

export function createRun(connection: Connection, details: CreateRun): Promise<Run> {
  return post(connection, "/runs", details);
}

export function startRun(connection: Connection, id: string): Promise<Run> {
  return post(connection, `${runPath(id)}/start`);
}

export function answerRun(connection: Connection, id: string, answer: Answer): Promise<Run> {
  return post(connection, `${runPath(id)}/answer`, answer);
}

export function decideSite(
  connection: Connection,
  id: string,
  requestId: string,
  decision: SiteDecision,
): Promise<Run> {
  const path = `${runPath(id)}/site-requests/${encodeURIComponent(requestId)}`;
  return post(connection, path, decision);
}

export function stopRun(connection: Connection, id: string): Promise<Run> {
  return post(connection, `${runPath(id)}/stop`);
}

export async function fetchRun(connection: Connection, id: string): Promise<Run> {
  const response = await call(connection, runPath(id));
  return Run.parse(await response.json());
}

export async function fetchRuns(connection: Connection): Promise<Run[]> {
  return z.array(Run).parse(await (await call(connection, "/runs")).json());
}

const browserPath = (id: string) => `${runPath(id)}/browser`;

/** Opens a page in the run's test browser, which starts if there is none. */
export function openBrowser(connection: Connection, id: string, url: string): Promise<Run> {
  return post(connection, browserPath(id), { url });
}

export async function closeBrowser(connection: Connection, id: string): Promise<Run> {
  const response = await call(connection, browserPath(id), { method: "DELETE" });
  return Run.parse(await response.json());
}

/** Resolves when it is done. */
export async function sendAction(connection: Connection, id: string, action: BrowserAction) {
  await send(connection, `${browserPath(id)}/actions`, action);
}

export async function sendInput(connection: Connection, id: string, inputs: BrowserInput[]) {
  await send(connection, `${browserPath(id)}/input`, { inputs });
}

export async function controlBrowser(connection: Connection, id: string, takenOver: boolean) {
  await send(connection, `${browserPath(id)}/control`, { takenOver });
}

/** Yields what the browser shows, until it closes or the signal aborts. */
export async function* watchBrowser(
  connection: Connection,
  id: string,
  signal?: AbortSignal,
): AsyncGenerator<{ view: BrowserView; picture?: Uint8Array }> {
  const response = await call(connection, `${browserPath(id)}/live`, signal ? { signal } : {});
  let buffer = Buffer.alloc(0);
  for await (const chunk of response.body ?? []) {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 8) {
      const viewEnd = 8 + buffer.readUInt32BE(0);
      const end = viewEnd + buffer.readUInt32BE(4);
      if (buffer.length < end) break;
      const view = BrowserView.parse(JSON.parse(buffer.toString("utf8", 8, viewEnd)));
      const picture = buffer.subarray(viewEnd, end);
      yield picture.length > 0 ? { view, picture } : { view };
      buffer = buffer.subarray(end);
    }
  }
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
