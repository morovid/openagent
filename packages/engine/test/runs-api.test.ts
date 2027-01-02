import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Event } from "@openagent/protocol";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createRun, fetchRun, fetchRuns, fetchStatus, followEvents } from "../src/client.ts";
import { type RunningEngine, startEngine } from "../src/engine.ts";
import { sampleRun } from "./sample-run.ts";

const details = { project: "/work/notes", request: "Add search" };

let home: string;
let engine: RunningEngine;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "openagent-"));
  engine = await startEngine(home);
});

afterEach(async () => {
  await engine.stop();
  await rm(home, { recursive: true, force: true });
});

/** Follows events until `count` have arrived, then disconnects. */
async function take(count: number, options: { after?: number; runId?: string } = {}) {
  const abort = new AbortController();
  const events: Event[] = [];
  for await (const event of followEvents(engine.connection, { ...options, signal: abort.signal })) {
    events.push(event);
    if (events.length === count) break;
  }
  abort.abort();
  return events;
}

test("a recorded run is identical after the engine restarts", async () => {
  const { id } = await createRun(engine.connection, details);
  for (const body of sampleRun) engine.store.append(id, body);
  const run = await fetchRun(engine.connection, id);
  const events = await take(sampleRun.length + 1);

  await engine.stop();
  engine = await startEngine(home);

  expect(await fetchRun(engine.connection, id)).toEqual(run);
  expect(await take(sampleRun.length + 1)).toEqual(events);
});

test("lists runs newest first", async () => {
  const first = await createRun(engine.connection, details);
  const second = await createRun(engine.connection, { ...details, mode: "bug" });
  expect(await fetchRuns(engine.connection)).toEqual([second, first]);
});

test("a client that disconnects and returns gets every event once, in order", async () => {
  const total = 1_000;
  const { id } = await createRun(engine.connection, details);
  const seen: Event[] = [];

  // Events keep arriving while the client reads, leaves and returns.
  const writing = (async () => {
    for (let attempt = 1; attempt < total; attempt++) {
      engine.store.append(id, { type: "step.started", step: "build", attempt });
      if (attempt % 25 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    }
  })();
  while (seen.length < total) {
    seen.push(
      ...(await take(Math.min(130, total - seen.length), { after: seen.at(-1)?.seq ?? 0 })),
    );
  }
  await writing;

  expect(seen).toEqual(engine.store.listEvents({ after: 0 }));
  expect(seen).toHaveLength(total);
});

test("the status tells where the events end, so a client can follow only new ones", async () => {
  expect((await fetchStatus(engine.connection)).lastEvent).toBe(0);
  const { id } = await createRun(engine.connection, details);
  const { lastEvent } = await fetchStatus(engine.connection);
  engine.store.append(id, { type: "run.started" });
  const [event] = await take(1, { after: lastEvent as number });
  expect(event?.body.type).toBe("run.started");
});

test("follows a single run when asked", async () => {
  const first = await createRun(engine.connection, details);
  const second = await createRun(engine.connection, details);
  const following = take(2, { runId: second.id });
  engine.store.append(first.id, { type: "run.started" });
  engine.store.append(second.id, { type: "run.started" });
  expect((await following).map((event) => [event.runId, event.body.type])).toEqual([
    [second.id, "run.created"],
    [second.id, "run.started"],
  ]);
});

test("stops while a client is still following", async () => {
  const waiting = take(1).catch(() => "ended");
  await new Promise((resolve) => setTimeout(resolve, 50));
  await engine.stop();
  expect(await waiting).toSatisfy((value) => value === "ended" || value.length === 0);
  engine = await startEngine(home);
});

test("explains what is wrong with a request", async () => {
  await expect(createRun(engine.connection, { ...details, project: "notes" })).rejects.toThrow(
    "absolute path",
  );
  await expect(createRun(engine.connection, { ...details, request: " " })).rejects.toThrow(
    "request is empty",
  );
  await expect(fetchRun(engine.connection, "missing")).rejects.toThrow("does not exist");
  await expect(take(1, { runId: "missing" })).rejects.toThrow("does not exist");
  await expect(take(1, { after: -1 })).rejects.toThrow("after");
  expect(await fetchRuns(engine.connection)).toEqual([]);
});
