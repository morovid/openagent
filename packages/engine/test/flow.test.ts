import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StepName } from "@openagent/protocol";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createRun, fetchRun, followEvents, startRun, stopRun } from "../src/client.ts";
import { type RunningEngine, startEngine } from "../src/engine.ts";
import type { StepContext, StepHandlers } from "../src/steps.ts";
import { type Scenario, stubSteps } from "../src/stubs.ts";
import { accept, approve, eventsOf, pathOf, play, reply, scenario } from "./play.ts";

let home: string;
let engine: RunningEngine;
/** Every call of a step, as the step saw it. */
let calls: StepContext[];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "openagent-"));
});

afterEach(async () => {
  await engine.stop();
  await rm(home, { recursive: true, force: true });
});

async function engineWith(script: Scenario, overrides: Partial<StepHandlers> = {}) {
  calls = [];
  const steps = Object.fromEntries(
    Object.entries({ ...stubSteps(script), ...overrides }).map(([name, handler]) => [
      name,
      (context: StepContext) => {
        calls.push(context);
        return handler(context);
      },
    ]),
  ) as StepHandlers;
  engine = await startEngine(home, { steps });
}

const fail = (reason: string, returnTo?: StepName) => ({
  verdict: "fail" as const,
  reason,
  ...(returnTo ? { returnTo } : {}),
});
const reasonsFor = (step: StepName, visit: number) =>
  calls.find((call) => call.step === step && call.visit === visit)?.feedback;

const checks = ["commands", "test-the-tests", "review", "qa"];
const increment = ["build", "write-tests", ...checks];
const ending = ["check-whole", "?decide", "finish"];
const small = { intake: [{ decisions: { mode: "change" as const, small: true } }] };

describe("forward", () => {
  test("a new feature passes every step in order", async () => {
    await engineWith(scenario({ spec: [{ decisions: { changesInterface: true } }] }));
    const run = await play(engine, [approve, accept]);
    expect(run).toMatchObject({ status: "finished", mode: "feature" });
    expect(run.increments).toEqual([{ id: "i1", title: "The whole change", status: "verified" }]);
    expect(pathOf(eventsOf(engine, run.id))).toEqual([
      ...["intake", "spec", "design", "?approve", "split"],
      ...increment,
      ...ending,
    ]);
  });

  test("a small change skips design, approval and split", async () => {
    await engineWith(scenario(small));
    const run = await play(engine, [accept]);
    expect(run).toMatchObject({ status: "finished", mode: "change" });
    expect(pathOf(eventsOf(engine, run.id))).toEqual(["intake", "spec", ...increment, ...ending]);
  });

  test("a bug is investigated first, and a mode chosen by the user wins", async () => {
    await engineWith(scenario({ intake: [{ decisions: { mode: "feature", small: true } }] }));
    const run = await play(engine, [accept], { mode: "bug" });
    expect(run).toMatchObject({ status: "finished", mode: "bug" });
    expect(pathOf(eventsOf(engine, run.id)).slice(0, 3)).toEqual([
      "intake",
      "investigate",
      "build",
    ]);
  });

  test("a small bug fix asks for approval when it changes behaviour", async () => {
    await engineWith(
      scenario({
        intake: [{ decisions: { mode: "bug", small: true } }],
        investigate: [{ decisions: { needsApproval: true } }],
      }),
    );
    const run = await play(engine, [approve, accept]);
    expect(pathOf(eventsOf(engine, run.id)).slice(0, 4)).toEqual([
      ...["intake", "investigate", "?approve", "build"],
    ]);
  });

  test("increments are built and verified one after another", async () => {
    await engineWith(
      scenario({
        split: [{ decisions: { increments: ["Store", "Page"] } }],
        // The second increment fails once and leaves the first alone.
        review: [{}, fail("Race in the page")],
      }),
    );
    const run = await play(engine, [approve, accept]);
    expect(run.increments).toEqual([
      { id: "i1", title: "Store", status: "verified" },
      { id: "i2", title: "Page", status: "verified" },
    ]);
    const builds = calls.filter(({ step }) => step === "build");
    expect(builds.map(({ increment, attempt }) => [increment?.id, attempt])).toEqual([
      ["i1", 1],
      ["i2", 1],
      ["i2", 2],
    ]);
  });
});

describe("return", () => {
  const arrows: [name: string, script: Parameters<typeof scenario>[0], returned: string[]][] = [
    ["commands to build", { commands: [fail("Type error")] }, ["commands", "build"]],
    [
      "commands to judge to build",
      { commands: [fail("Test failed", "judge")], judge: [fail("Code is wrong", "build")] },
      ["commands", "judge", "build"],
    ],
    [
      "commands to judge to write tests",
      { commands: [fail("Test failed", "judge")], judge: [fail("Test is wrong", "write-tests")] },
      ["commands", "judge", "write-tests"],
    ],
    [
      "test the tests to write tests",
      { "test-the-tests": [fail("Test is weak")] },
      ["commands", "test-the-tests", "write-tests"],
    ],
    [
      "review to build",
      { review: [fail("Race condition")] },
      ["commands", "test-the-tests", "review", "build"],
    ],
    [
      "QA to build and a regression test",
      { qa: [fail("Double submit")] },
      [...checks, "build", "write-tests"],
    ],
    [
      "the final check to build",
      { "check-whole": [fail("Criterion 2 has no evidence")] },
      [...checks, "check-whole", "build"],
    ],
  ];

  test.each(arrows)("%s, and all checks run again", async (_name, script, returned) => {
    await engineWith(scenario({ ...small, ...script }));
    const run = await play(engine, [accept]);
    expect(run.status).toBe("finished");
    expect(run.increments).toMatchObject([{ status: "verified" }]);
    expect(pathOf(eventsOf(engine, run.id))).toEqual([
      ...["intake", "spec", "build", "write-tests"],
      ...returned,
      ...checks,
      ...ending,
    ]);
  });

  test("the reason travels with the work and is gone afterwards", async () => {
    await engineWith(
      scenario({
        ...small,
        commands: [fail("Test failed", "judge")],
        judge: [fail("Code is wrong", "build")],
        qa: [fail("Double submit")],
      }),
    );
    await play(engine, [accept]);
    expect(reasonsFor("build", 1)).toEqual([]);
    expect(reasonsFor("judge", 1)).toEqual([{ from: "commands", reason: "Test failed" }]);
    expect(reasonsFor("build", 2)).toEqual([
      { from: "commands", reason: "Test failed" },
      { from: "judge", reason: "Code is wrong" },
    ]);
    expect(reasonsFor("commands", 2)).toEqual([]);
    expect(reasonsFor("build", 3)).toEqual([{ from: "qa", reason: "Double submit" }]);
    expect(reasonsFor("write-tests", 2)).toEqual([{ from: "qa", reason: "Double submit" }]);
  });

  test("a step that throws or gives an invalid result tries again itself", async () => {
    const results = [
      () => Promise.reject(new Error("Provider is down")),
      async () => ({ verdict: "fail", reason: "", outputs: [], usage: { reported: false } }),
    ] as unknown as StepHandlers["review"][];
    const stubs = stubSteps();
    await engineWith(scenario(small), {
      review: (context) => (results[context.visit - 1] ?? stubs.review)(context),
    });
    const run = await play(engine, [accept]);
    expect(run.status).toBe("finished");
    const path = pathOf(eventsOf(engine, run.id));
    expect(path.filter((step) => step === "build")).toHaveLength(1);
    expect(path.filter((step) => step === "review")).toHaveLength(3);
    expect(reasonsFor("review", 3)).toMatchObject([
      { reason: expect.stringContaining("Provider is down") },
      { reason: expect.stringContaining("must give a reason") },
    ]);
  });
});

describe("build and write tests", () => {
  const stepsUntilChecks = () =>
    calls
      .map(({ step }) => step)
      .slice(
        2,
        calls.findIndex(({ step }) => step === "commands"),
      );

  test("run at the same time", async () => {
    const stubs = stubSteps();
    let started = 0;
    let release = () => {};
    const bothStarted = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Each waits for the other, so one after the other would never finish.
    const meet = async (context: StepContext) => {
      if (++started === 2) release();
      await bothStarted;
      return stubs[context.step](context);
    };
    await engineWith(scenario(small), { build: meet, "write-tests": meet });
    expect(await play(engine, [accept])).toMatchObject({ status: "finished" });
  });

  test("only the one that failed tries again", async () => {
    await engineWith(scenario({ ...small, "write-tests": [fail("No test for criterion 2")] }));
    await play(engine, [accept]);
    expect(stepsUntilChecks()).toEqual(["build", "write-tests", "write-tests"]);
    expect(reasonsFor("write-tests", 2)).toEqual([
      { from: "write-tests", reason: "No test for criterion 2" },
    ]);
  });

  test("questions of both are asked one by one, and each gets its own answer", async () => {
    const unclear = (reason: string) => [{ verdict: "unclear" as const, reason }];
    await engineWith(
      scenario({ ...small, build: unclear("Which icon?"), "write-tests": unclear("Which limit?") }),
    );
    const run = await play(engine, [{ text: "A magnifier" }, { text: "Fifty" }, accept]);
    expect(run.status).toBe("finished");
    expect(stepsUntilChecks()).toEqual(["build", "write-tests", "build", "write-tests"]);
    expect(reasonsFor("build", 2)?.map(({ reason }) => reason)).toEqual([
      "Which icon?",
      "A magnifier",
    ]);
    expect(reasonsFor("write-tests", 2)?.map(({ reason }) => reason)).toEqual([
      "Which limit?",
      "Fifty",
    ]);
  });

  test("a limit in one pauses the run, and changing the spec starts both again", async () => {
    await engineWith(
      scenario({
        ...small,
        build: Array.from({ length: 5 }, () => fail("No change made")),
      }),
    );
    const paused = await play(engine, []);
    expect(paused).toMatchObject({ question: { kind: "limit-reached", step: "build" } });
    expect(calls.filter(({ step }) => step === "write-tests")).toHaveLength(1);
    const run = await reply(engine, paused, [{ optionId: "change-spec", text: "Simpler" }, accept]);
    expect(run).toMatchObject({ status: "finished", increments: [{ id: "i2" }] });
    expect(calls.filter(({ step }) => step === "write-tests")).toHaveLength(2);
  });
});

describe("questions", () => {
  test("feedback instead of approval returns to the spec", async () => {
    await engineWith(scenario({}));
    const run = await play(engine, [{ text: "Search titles only" }, approve, accept]);
    expect(run.status).toBe("finished");
    expect(pathOf(eventsOf(engine, run.id)).slice(0, 5)).toEqual([
      ...["intake", "spec", "?approve", "spec", "?approve"],
    ]);
    expect(reasonsFor("spec", 2)).toEqual([{ from: "user", reason: "Search titles only" }]);
  });

  test("an unclear judge asks, and gets the answer with its case", async () => {
    await engineWith(
      scenario({
        ...small,
        commands: [fail("Empty search shows all notes", "judge")],
        judge: [
          { verdict: "unclear", reason: "What should an empty search show?" },
          fail("Code is wrong", "build"),
        ],
      }),
    );
    const asked = await play(engine, []);
    expect(asked).toMatchObject({
      status: "waiting",
      question: { kind: "clarification", text: "What should an empty search show?" },
    });
    expect(await reply(engine, asked, [{ text: "Nothing" }, accept])).toMatchObject({
      status: "finished",
    });
    expect(reasonsFor("judge", 2)).toEqual([
      { from: "commands", reason: "Empty search shows all notes" },
      { from: "judge", reason: "What should an empty search show?" },
      { from: "user", reason: "Nothing" },
    ]);
  });

  test("feedback at the end leads to a new attempt and a new final check", async () => {
    await engineWith(scenario(small));
    const run = await play(engine, [{ text: "Make it blue" }, accept]);
    expect(run.status).toBe("finished");
    expect(pathOf(eventsOf(engine, run.id))).toEqual([
      ...["intake", "spec", ...increment, "check-whole", "?decide"],
      ...[...increment, ...ending],
    ]);
    expect(reasonsFor("build", 2)).toEqual([{ from: "user", reason: "Make it blue" }]);
  });

  test("refuses answers that don't fit", async () => {
    await engineWith(scenario(small));
    const run = await play(engine, []);
    await expect(reply(engine, run, [{ optionId: "approve" }])).rejects.toThrow("no option");
    await expect(startRun(engine.connection, run.id)).rejects.toThrow("already started");
    await reply(engine, run, [accept]);
    await expect(reply(engine, run, [accept])).rejects.toThrow("already finished");
  });
});

describe("limit", () => {
  const failing = (times: number) =>
    scenario({
      ...small,
      review: Array.from({ length: times }, (_, index) => fail(`Problem ${index + 1}`)),
    });
  const reviews = () => calls.filter(({ step }) => step === "review").length;

  test("four failures of a check don't pause the run", async () => {
    await engineWith(failing(4));
    expect(await play(engine, [])).toMatchObject({ question: { kind: "final-decision" } });
  });

  test("the fifth failure pauses with a report, and continuing grants five more", async () => {
    await engineWith(failing(10));
    const paused = await play(engine, []);
    expect(reviews()).toBe(5);
    expect(paused).toMatchObject({
      status: "waiting",
      question: {
        kind: "limit-reached",
        step: "review",
        options: [{ id: "continue" }, { id: "change-spec" }, { id: "stop" }],
      },
    });
    expect(paused.question?.text).toBe(
      'Review failed 5 times in "The whole change".\n\n' +
        "1. Problem 1\n2. Problem 2\n3. Problem 3\n4. Problem 4\n5. Problem 5",
    );

    const again = await reply(engine, paused, [{ optionId: "continue", text: "Use a lock" }]);
    expect(reviews()).toBe(10);
    expect(again.question?.text).toContain("Review failed 10 times");
    expect(reasonsFor("build", 6)).toEqual([
      { from: "review", reason: "Problem 5" },
      { from: "user", reason: "Use a lock" },
    ]);
    expect(await reply(engine, again, [{ optionId: "continue" }, accept])).toMatchObject({
      status: "finished",
    });
  });

  test("each check and each increment has its own count", async () => {
    const four = [fail("a"), fail("b"), fail("c"), fail("d")];
    await engineWith(
      scenario({
        split: [{ decisions: { increments: ["Store", "Page"] } }],
        commands: four,
        review: [...four, {}, ...four],
      }),
    );
    expect(await play(engine, [approve, accept])).toMatchObject({ status: "finished" });
  });

  test("changing the spec starts over with fresh counts and new increments", async () => {
    await engineWith(failing(9));
    const run = await play(engine, [
      { optionId: "change-spec", text: "Drop the live search" },
      accept,
    ]);
    expect(run).toMatchObject({ status: "finished", increments: [{ id: "i2" }] });
    expect(reasonsFor("spec", 2)).toMatchObject([
      { from: "review", reason: expect.stringContaining("failed 5 times") },
      { from: "user", reason: "Drop the live search" },
    ]);
  });

  test("stopping ends the run", async () => {
    await engineWith(failing(5));
    const run = await play(engine, [{ optionId: "stop" }]);
    expect(run.status).toBe("stopped");
    expect(pathOf(eventsOf(engine, run.id)).at(-1)).toBe("?review");
  });

  test("a failed finish is never repeated without asking", async () => {
    await engineWith(scenario({ ...small, finish: [fail("Push refused")] }));
    const paused = await play(engine, [accept]);
    expect(paused).toMatchObject({ question: { kind: "limit-reached", step: "finish" } });
    expect(await reply(engine, paused, [{ optionId: "continue" }])).toMatchObject({
      status: "finished",
    });
  });
});

describe("events", () => {
  test("rebuild the path, with attempts, reasons and tokens", async () => {
    await engineWith(
      scenario({
        ...small,
        review: [
          {
            ...fail("Race condition"),
            usage: { reported: true, inputTokens: 700, outputTokens: 30 },
          },
        ],
      }),
    );
    const run = await play(engine, [accept]);
    const events = eventsOf(engine, run.id);
    expect(pathOf(events).filter((step) => !step.startsWith("?"))).toEqual(
      calls.map(({ step }) => step),
    );
    const finished = events.flatMap(({ body }) => (body.type === "step.finished" ? [body] : []));
    expect(finished.map(({ execution }) => execution)).toEqual(finished.map((_, i) => i + 1));
    expect(finished.filter(({ step }) => step === "review")).toMatchObject([
      {
        attempt: 1,
        incrementId: "i1",
        durationMs: expect.any(Number),
        result: {
          verdict: "fail",
          reason: "Race condition",
          usage: { reported: true, inputTokens: 700, outputTokens: 30 },
        },
      },
      { attempt: 2, result: { verdict: "pass", usage: { reported: false } } },
    ]);
  });
});

describe("interruption", () => {
  const slow = scenario({ ...small, build: [{ delayMs: 60_000 }] });

  async function startAndReachBuild() {
    const run = await createRun(engine.connection, { project: "/work/notes", request: "x" });
    await startRun(engine.connection, run.id);
    for await (const { body } of followEvents(engine.connection, { runId: run.id })) {
      if (body.type === "step.started" && body.step === "build") break;
    }
    return run.id;
  }

  test("stopping a run aborts its work at once, also when the step ignores it", async () => {
    let aborted = false;
    await engineWith(slow, {
      build: ({ signal }) => {
        signal.addEventListener("abort", () => {
          aborted = true;
        });
        return new Promise(() => {});
      },
    });
    const id = await startAndReachBuild();
    expect(await stopRun(engine.connection, id)).toMatchObject({ status: "stopped" });
    expect(aborted).toBe(true);
    expect(eventsOf(engine, id).at(-1)?.body.type).toBe("run.stopped");
    await expect(stopRun(engine.connection, id)).rejects.toThrow("already stopped");
  });

  test("closing the engine interrupts a run, and the next start continues it", async () => {
    await engineWith(slow);
    const id = await startAndReachBuild();
    await engine.stop();
    await engineWith(scenario(small));
    const { question } = await fetchRunWhenWaiting(id);
    expect(question?.kind).toBe("final-decision");
    expect(calls[0]).toMatchObject({ step: "build", attempt: 1, visit: 1 });
    // The tests were written before the engine closed, so only the build runs again.
    expect(calls.map(({ step }) => step)).toEqual(["build", ...checks, "check-whole"]);
  });

  test("an answer saved just before a crash still counts after it", async () => {
    await engineWith(scenario(small));
    const run = await play(engine, []);
    // Saved, but never handed to the flow.
    engine.store.append(run.id, {
      type: "question.answered",
      answer: { questionId: run.question?.id as string, optionId: "accept" },
    });
    await engine.stop();
    await engineWith(scenario(small));
    for await (const { body } of followEvents(engine.connection, { runId: run.id })) {
      if (body.type === "run.finished") break;
    }
    expect(calls.map(({ step }) => step)).toEqual(["finish"]);
  });

  async function fetchRunWhenWaiting(id: string) {
    for await (const { body } of followEvents(engine.connection, { runId: id })) {
      if (body.type === "question.asked") break;
    }
    return fetchRun(engine.connection, id);
  }
});
