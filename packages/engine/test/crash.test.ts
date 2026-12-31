import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EngineConnection, Event } from "@openagent/protocol";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createRun, followEvents, startRun } from "../src/client.ts";
import { readConnection } from "../src/connection.ts";
import { pathOf } from "./play.ts";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

let home: string;
let child: ChildProcess;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "openagent-"));
});

afterEach(async () => {
  child.kill("SIGKILL");
  await rm(home, { recursive: true, force: true });
});

async function launch(scenario: string): Promise<EngineConnection> {
  child = spawn(process.execPath, [cli, "engine", "--scenario", scenario], {
    env: { ...process.env, OPENAGENT_HOME: home },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(child.stdout as NodeJS.ReadableStream, "data");
  return (await readConnection(home)) as EngineConnection;
}

test("a run survives an engine that is killed again and again", async () => {
  const file = join(home, "scenario.json");
  const steps = {
    intake: [{ decisions: { mode: "change", small: true } }],
    build: [{ delayMs: 40 }, { delayMs: 40 }],
    commands: [{ verdict: "fail", reason: "Type error", delayMs: 40 }, { delayMs: 40 }],
    review: [{ delayMs: 40 }],
    qa: [{ delayMs: 40 }],
  };
  await writeFile(file, JSON.stringify({ steps }));

  let connection = await launch(file);
  const { id } = await createRun(connection, { project: "/work/notes", request: "x" });
  await startRun(connection, id);

  const events: Event[] = [];
  let kills = 0;
  // Kills the engine at a different moment each time, both during and between steps.
  while (events.at(-1)?.body.type !== "question.asked") {
    const abort = new AbortController();
    const timer = kills < 6 ? setTimeout(() => child.kill("SIGKILL"), 15 + kills * 9) : undefined;
    try {
      const after = events.at(-1)?.seq ?? 0;
      for await (const event of followEvents(connection, {
        after,
        runId: id,
        signal: abort.signal,
      })) {
        events.push(event);
        if (event.body.type === "question.asked") break;
      }
    } catch {
      // The connection breaks when the engine dies.
    }
    clearTimeout(timer);
    abort.abort();
    if (events.at(-1)?.body.type === "question.asked") break;
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
    kills++;
    connection = await launch(file);
  }

  expect(kills).toBeGreaterThanOrEqual(3);
  const checks = ["commands", "test-the-tests", "review", "qa"];
  expect(pathOf(events)).toEqual([
    ...["intake", "spec", "build", "write-tests", "commands", "build"],
    ...[...checks, "check-whole", "?decide"],
  ]);
  // Every start beyond the finished steps is one that a kill interrupted.
  const starts = events.filter(({ body }) => body.type === "step.started").length;
  const finishes = events.filter(({ body }) => body.type === "step.finished").length;
  expect(starts - finishes).toBeLessThanOrEqual(kills);
}, 30_000);
