import { createHash, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import {
  Answer,
  CreateRun,
  type EngineStatus,
  type ErrorResponse,
  type Run,
  SiteDecision,
} from "@openagent/protocol";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { eventStream } from "./event-stream.ts";
import { RejectedEvent } from "./run-state.ts";
import type { Runner } from "./runner.ts";
import type { RunStore } from "./store.ts";
import { engineVersion } from "./version.ts";

const digest = (value: string) => createHash("sha256").update(value).digest();

class RequestError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new RequestError(400, z.prettifyError(result.error));
  return result.data;
}

const EventQuery = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  run: z.string().optional(),
});

/** Builds the HTTP service. Every route, including unknown ones, requires the launch token. */
export function buildServer(token: string, store: RunStore, runner: Runner): FastifyInstance {
  const server = Fastify({ forceCloseConnections: true });
  const startedAt = new Date().toISOString();
  const expected = digest(`Bearer ${token}`);

  const existingRun = (id: string): Run => {
    const run = store.getRun(id);
    if (!run) throw new RequestError(404, `Run ${id} does not exist`);
    return run;
  };

  server.addHook("onRequest", async (request) => {
    if (!timingSafeEqual(digest(request.headers.authorization ?? ""), expected)) {
      throw new RequestError(401, "Missing or wrong engine token");
    }
  });

  server.setNotFoundHandler(async () => {
    throw new RequestError(404, "Not found");
  });

  server.setErrorHandler<Error & { statusCode?: number }>(async (error, _request, reply) => {
    const status = error instanceof RejectedEvent ? 409 : (error.statusCode ?? 500);
    if (status >= 500) console.error(error);
    const body: ErrorResponse = {
      error: status >= 500 ? "The engine failed, see its log" : error.message,
    };
    return reply.code(status).send(body);
  });

  server.get("/status", async (): Promise<EngineStatus> => {
    return {
      version: engineVersion,
      pid: process.pid,
      startedAt,
      lastEvent: store.lastEvent(),
    };
  });

  server.post("/runs", async (request, reply): Promise<Run> => {
    const run = store.createRun(parse(CreateRun, request.body));
    reply.code(201);
    return run;
  });

  server.get("/runs", async (): Promise<Run[]> => store.listRuns());

  server.get<{ Params: { id: string } }>("/runs/:id", async (request): Promise<Run> => {
    return existingRun(request.params.id);
  });

  server.post<{ Params: { id: string } }>("/runs/:id/start", async (request): Promise<Run> => {
    return runner.start(existingRun(request.params.id).id);
  });

  server.post<{ Params: { id: string } }>("/runs/:id/answer", async (request): Promise<Run> => {
    const { id } = existingRun(request.params.id);
    return runner.answer(id, parse(Answer, request.body));
  });

  server.post<{ Params: { id: string; requestId: string } }>(
    "/runs/:id/site-requests/:requestId",
    async (request): Promise<Run> => {
      const { id } = existingRun(request.params.id);
      const { allow } = parse(SiteDecision, request.body);
      const { requestId } = request.params;
      store.append(id, { type: "site.decided", requestId, allow });
      return existingRun(id);
    },
  );

  server.post<{ Params: { id: string } }>("/runs/:id/stop", async (request): Promise<Run> => {
    return runner.stop(existingRun(request.params.id).id);
  });

  server.get("/events", async (request, reply) => {
    const { after, run } = parse(EventQuery, request.query);
    if (run !== undefined) existingRun(run);
    const disconnected = new AbortController();
    reply.raw.once("close", () => disconnected.abort());
    reply.type("text/event-stream").header("cache-control", "no-store");
    return reply.send(
      Readable.from(eventStream(store, { after, runId: run }, disconnected.signal)),
    );
  });

  return server;
}
