import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EventBody, Run, StepResult } from "@openagent/protocol";
import { afterEach, beforeEach, expect, test } from "vitest";
import { applyEvent } from "../src/run-state.ts";
import { RunStore } from "../src/store.ts";
import { sampleRun } from "./sample-run.ts";

const details = { project: "/work/notes", request: "Add search" };

let home: string;
let store: RunStore;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "openagent-"));
  store = new RunStore(home);
});

afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

test("a run's events alone rebuild its state", () => {
  const { id } = store.createRun(details);
  for (const body of sampleRun) store.append(id, body);

  let rebuilt: Run | undefined;
  for (const event of store.listEvents({ after: 0, runId: id })) {
    rebuilt = applyEvent(rebuilt, event);
    // Between events too, not only at the end.
    expect(rebuilt.updatedAt).toBe(event.at);
  }
  expect(rebuilt).toEqual(store.getRun(id));
  expect(rebuilt).toMatchObject({
    ...details,
    mode: "feature",
    status: "finished",
    increments: [{ status: "verified" }],
  });
  expect(rebuilt).not.toHaveProperty("question");
});

test("a waiting run carries its open question", () => {
  const { id } = store.createRun(details);
  for (const body of sampleRun.slice(0, 5)) store.append(id, body);
  expect(store.getRun(id)).toMatchObject({ status: "waiting", question: { id: "q1" } });
});

test("rejects invalid step results with a clear message and saves nothing", () => {
  const { id } = store.createRun(details);
  store.append(id, { type: "run.started" });
  const before = store.listEvents({ after: 0 });
  const usage = { reported: false } as const;
  const cases: [result: unknown, message: RegExp][] = [
    [{ verdict: "fail", reason: " ", outputs: [], usage }, /must give a reason.*result\.reason/s],
    [{ verdict: "maybe", outputs: [], usage }, /result\.verdict/],
    [{ verdict: "pass", outputs: [] }, /result\.usage/],
    [
      {
        verdict: "pass",
        outputs: [],
        usage: { reported: true, inputTokens: -1, outputTokens: 0 },
      },
      /result\.usage\.inputTokens/,
    ],
  ];
  for (const [result, message] of cases) {
    const body: EventBody = {
      type: "step.finished",
      step: "review",
      attempt: 1,
      durationMs: 1,
      result: result as StepResult,
    };
    expect(() => store.append(id, body)).toThrow(message);
  }
  expect(store.listEvents({ after: 0 })).toEqual(before);
});

test("rejects events that can't follow the run's state and saves nothing", () => {
  expect(() => store.append("missing", { type: "run.started" })).toThrow("does not exist");

  const { id } = store.createRun(details);
  for (const body of sampleRun.slice(0, 5)) store.append(id, body);
  const before = store.listEvents({ after: 0 });
  const answer = (value: object): EventBody => ({
    type: "question.answered",
    answer: { questionId: "q1", ...value },
  });
  expect(() => store.append(id, answer({}))).toThrow("needs an option or text");
  expect(() => store.append(id, answer({ optionId: "no" }))).toThrow("has no option no");
  expect(() => store.append(id, answer({ questionId: "q2", text: "Yes" }))).toThrow("not open");
  expect(() => store.append(id, { type: "run.created", ...details })).toThrow("already exists");
  expect(store.listEvents({ after: 0 })).toEqual(before);

  store.append(id, { type: "run.stopped" });
  expect(store.getRun(id)).not.toHaveProperty("question");
  expect(() => store.append(id, { type: "run.started" })).toThrow("already stopped");
});

test("the database itself refuses to change or delete events", () => {
  store.createRun(details);
  const db = new DatabaseSync(join(home, "runs.db"));
  expect(() => db.exec("UPDATE events SET at = ''")).toThrow("append-only");
  expect(() => db.exec("DELETE FROM events")).toThrow("append-only");
  db.close();
});

test("keeps the run history readable by its owner only", async () => {
  store.createRun(details);
  for (const file of ["runs.db", "runs.db-wal"]) {
    expect((await stat(join(home, file))).mode & 0o777).toBe(0o600);
  }
});

test("refuses a history saved by a newer version and leaves it unchanged", () => {
  const db = new DatabaseSync(join(home, "runs.db"));
  db.exec("PRAGMA user_version = 99");
  expect(() => new RunStore(home)).toThrow("newer version");
  expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 99 });
  db.close();
});
