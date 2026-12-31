import { createHash, timingSafeEqual } from "node:crypto";
import type { EngineStatus, ErrorResponse } from "@openagent/protocol";
import Fastify, { type FastifyInstance } from "fastify";
import { engineVersion } from "./version.ts";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Builds the HTTP service. Every route, including unknown ones, requires the launch token. */
export function buildServer(token: string): FastifyInstance {
  const server = Fastify();
  const startedAt = new Date().toISOString();
  const expected = digest(`Bearer ${token}`);

  server.addHook("onRequest", async (request, reply) => {
    if (!timingSafeEqual(digest(request.headers.authorization ?? ""), expected)) {
      const body: ErrorResponse = { error: "Missing or wrong engine token" };
      return reply.code(401).send(body);
    }
  });

  server.setNotFoundHandler(async (_request, reply) => {
    const body: ErrorResponse = { error: "Not found" };
    return reply.code(404).send(body);
  });

  server.get("/status", async (): Promise<EngineStatus> => {
    return { version: engineVersion, pid: process.pid, startedAt };
  });

  return server;
}
