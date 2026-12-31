import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { ProviderSettings } from "../src/providers.ts";

/*
 * Stands in for real model providers. It speaks the formats of two of them, so the whole path
 * through OpenCode is tested without keys, except for how a real model behaves.
 */

export type Reply =
  | { text: string }
  | { tool: string; input: unknown }
  | { status: number; message: string }
  /** Never answers. */
  | "hang";

export interface ModelRequest {
  provider: "openai-like" | "anthropic-like";
  key: string | undefined;
  tools: string[];
  /** Everything the model was sent, as JSON. */
  body: string;
}

export interface ModelServer {
  requests: ModelRequest[];
  providers: Record<ModelRequest["provider"], ProviderSettings>;
  /** What the model answers, in order. After that, it says "Done." */
  script(...replies: Reply[]): void;
  reportTokens: boolean;
  close(): Promise<void>;
}

type Send = (event: Record<string, unknown>) => void;

function openAi(send: Send, reply: Exclude<Reply, "hang" | { status: number }>, tokens: boolean) {
  const chunk = (fields: object) => send({ id: "1", object: "chat.completion.chunk", ...fields });
  const called = "tool" in reply;
  const call = called && {
    index: 0,
    id: `call-${Math.random()}`,
    type: "function",
    function: { name: reply.tool, arguments: JSON.stringify(reply.input) },
  };
  const delta = call ? { tool_calls: [call] } : { content: "text" in reply ? reply.text : "" };
  chunk({ choices: [{ index: 0, delta: { role: "assistant", ...delta } }] });
  chunk({ choices: [{ index: 0, delta: {}, finish_reason: called ? "tool_calls" : "stop" }] });
  if (tokens) {
    chunk({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });
  }
}

function anthropic(
  send: Send,
  reply: Exclude<Reply, "hang" | { status: number }>,
  tokens: boolean,
) {
  const called = "tool" in reply;
  const usage = { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 40 };
  const message = { id: "1", type: "message", role: "assistant", model: "small", content: [] };
  send({ type: "message_start", message: tokens ? { ...message, usage } : message });
  send({
    type: "content_block_start",
    index: 0,
    content_block: called
      ? {
          type: "tool_use",
          id: `call-${Math.random()}`.replace(".", ""),
          name: reply.tool,
          input: {},
        }
      : { type: "text", text: "" },
  });
  send({
    type: "content_block_delta",
    index: 0,
    delta: called
      ? { type: "input_json_delta", partial_json: JSON.stringify(reply.input) }
      : { type: "text_delta", text: reply.text },
  });
  send({ type: "content_block_stop", index: 0 });
  send({
    type: "message_delta",
    delta: { stop_reason: called ? "tool_use" : "end_turn" },
    ...(tokens ? { usage: { output_tokens: 10 } } : {}),
  });
  send({ type: "message_stop" });
}

export async function startModelServer(): Promise<ModelServer> {
  let replies: Reply[] = [];
  const answer = (provider: ModelRequest["provider"], response: ServerResponse) => {
    const reply = replies.shift() ?? { text: "Done." };
    if (reply === "hang") return;
    if ("status" in reply) {
      response.writeHead(reply.status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { type: "error", message: reply.message } }));
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const speak = provider === "openai-like" ? openAi : anthropic;
    speak(
      (event) => {
        const name = provider === "anthropic-like" ? `event: ${event.type}\n` : "";
        response.write(`${name}data: ${JSON.stringify(event)}\n\n`);
      },
      reply,
      server.reportTokens,
    );
    response.end(provider === "openai-like" ? "data: [DONE]\n\n" : undefined);
  };

  const http = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => {
      body += part;
    });
    request.on("end", () => {
      const provider = request.url?.endsWith("/messages") ? "anthropic-like" : "openai-like";
      const { tools = [] } = JSON.parse(body) as {
        tools?: { name?: string; function?: { name: string } }[];
      };
      server.requests.push({
        provider,
        key: request.headers["x-api-key"]?.toString() ?? request.headers.authorization,
        tools: tools.map((tool) => tool.name ?? tool.function?.name ?? "").sort(),
        body,
      });
      answer(provider, response);
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const settings = {
    baseURL: `http://127.0.0.1:${(http.address() as AddressInfo).port}/v1`,
    apiKey: "test-key",
  };
  const models = {
    small: {
      limit: { context: 100_000, output: 4000 },
      capabilities: { tools: true, input: ["text"], output: ["text"] },
    },
  };
  const server: ModelServer = {
    requests: [],
    reportTokens: true,
    providers: {
      "openai-like": { package: "@opencode/ai/providers/openai-compatible", settings, models },
      "anthropic-like": { package: "@opencode/ai/providers/anthropic", settings, models },
    },
    script(...next) {
      replies = next;
    },
    async close() {
      const closed = new Promise((resolve) => http.close(resolve));
      http.closeAllConnections();
      await closed;
    },
  };
  return server;
}
