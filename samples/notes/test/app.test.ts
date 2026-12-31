import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import { createApp } from "../src/app.ts";
import { memoryStore } from "../src/store.ts";

let server: Server;
let base: string;

beforeEach(async () => {
  server = createApp(memoryStore()).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  server.close();
  server.closeAllConnections();
});

const post = (body: string) => fetch(`${base}/api/notes`, { method: "POST", body });
const list = async () => (await fetch(`${base}/api/notes`)).json();

test("adds, lists and deletes a note", async () => {
  const created = await post(JSON.stringify({ text: "  Buy milk " }));
  assert.equal(created.status, 201);
  const note = (await created.json()) as { id: number };
  assert.deepEqual(note, { id: note.id, text: "Buy milk" });
  assert.deepEqual(await list(), [note]);

  const remove = () => fetch(`${base}/api/notes/${note.id}`, { method: "DELETE" });
  assert.equal((await remove()).status, 204);
  assert.equal((await remove()).status, 404);
  assert.deepEqual(await list(), []);
});

test("refuses invalid notes and keeps none of them", async () => {
  const bodies = [
    "not json",
    "null",
    "{}",
    JSON.stringify({ text: 5 }),
    JSON.stringify({ text: "   " }),
    JSON.stringify({ text: "a\0b" }),
    JSON.stringify({ text: "x".repeat(501) }),
  ];
  for (const body of bodies) assert.equal((await post(body)).status, 400, body);
  assert.equal((await post("x".repeat(20_000))).status, 413);
  assert.deepEqual(await list(), []);
});

test("accepts a note of exactly 500 characters", async () => {
  assert.equal((await post(JSON.stringify({ text: "x".repeat(500) }))).status, 201);
});

test("answers 404 for ids that are out of range and unknown paths", async () => {
  const remove = await fetch(`${base}/api/notes/99999999999999`, { method: "DELETE" });
  assert.equal(remove.status, 404);
  assert.equal((await fetch(`${base}/../package.json`)).status, 404);
  assert.equal((await fetch(`${base}/constructor`)).status, 404);
});

test("serves the page", async () => {
  const response = await fetch(base);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /<h1>Notes<\/h1>/);
});
