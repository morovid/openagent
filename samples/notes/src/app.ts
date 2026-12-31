import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { NoteStore } from "./store.ts";

const maxTextLength = 500;
const maxBodyBytes = 10_000;
const maxId = 2_147_483_647;

const pages: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createApp(store: NoteStore): Server {
  return createServer(async (request, response) => {
    try {
      await handle(store, request, response);
    } catch (error) {
      const known = error instanceof RequestError;
      if (!known) console.error(error);
      sendJson(response, known ? error.status : 500, {
        error: known ? error.message : "Something went wrong",
      });
    }
  });
}

async function handle(store: NoteStore, request: IncomingMessage, response: ServerResponse) {
  const path = (request.url ?? "/").split("?")[0] ?? "/";
  const route = `${request.method} ${path}`;

  if (route === "GET /api/notes") return sendJson(response, 200, await store.list());

  if (route === "POST /api/notes") {
    return sendJson(response, 201, await store.add(parseText(await readBody(request))));
  }

  const id = /^DELETE \/api\/notes\/(\d+)$/.exec(route)?.[1];
  if (id) {
    const removed = Number(id) <= maxId && (await store.remove(Number(id)));
    if (!removed) throw new RequestError(404, "Note not found");
    response.writeHead(204).end();
    return;
  }

  const page = request.method === "GET" && Object.hasOwn(pages, path) ? pages[path] : undefined;
  if (!page) throw new RequestError(404, "Not found");
  const content = await readFile(new URL(`../public/${page[0]}`, import.meta.url));
  response.writeHead(200, { "content-type": page[1] }).end(content);
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= maxBodyBytes) chunks.push(chunk);
  }
  if (size > maxBodyBytes) throw new RequestError(413, "Request is too large");
  return Buffer.concat(chunks).toString("utf8");
}

function parseText(body: string): string {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new RequestError(400, "Body must be JSON");
  }
  const text = (value as { text?: unknown } | null)?.text;
  if (typeof text !== "string" || text.trim() === "") {
    throw new RequestError(400, "Write something first");
  }
  if (text.includes("\0")) throw new RequestError(400, "Text has an invalid character");
  const trimmed = text.trim();
  if (trimmed.length > maxTextLength) {
    throw new RequestError(400, `Keep a note under ${maxTextLength + 1} characters`);
  }
  return trimmed;
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}
