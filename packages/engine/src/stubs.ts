import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Decisions, StepName, StepResult } from "@openagent/protocol";
import { z } from "zod";
import type { AgentRunner, WorkspaceProvider } from "./contracts.ts";
import type { WorkStep } from "./flow.ts";
import type { StepHandler, StepHandlers } from "./steps.ts";

/*
 * Stand-ins for the steps that aren't built yet. They do no work, and return what a scenario says.
 * Tests keep using them after the real steps exist.
 */

const ScriptedResult = z.object({
  verdict: z.enum(["pass", "fail", "unclear"]).default("pass"),
  reason: z.string().optional(),
  returnTo: StepName.optional(),
  decisions: Decisions.optional(),
  outputs: z.array(z.unknown()).default([]),
  usage: z.unknown().default({ reported: false }),
  delayMs: z.int().nonnegative().default(0),
});

/** For each step, its results in order. A step that runs more often than that passes. */
export const Scenario = z.strictObject({
  steps: z.partialRecord(StepName, z.array(ScriptedResult)),
});
export type Scenario = z.infer<typeof Scenario>;

export async function readScenario(file: string): Promise<Scenario> {
  const parsed = Scenario.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error(`Invalid scenario:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** Answers every task with the given result. */
export function fakeAgentRunner(result: StepResult, delayMs = 0): AgentRunner {
  return {
    async run(_task, signal) {
      if (delayMs > 0) await delay(delayMs, undefined, { signal });
      return result;
    },
    async close() {},
  };
}

/** Hands out the project folder itself and changes nothing in it. */
export const fakeWorkspaces: WorkspaceProvider = {
  async open(run) {
    return {
      folder: run.project,
      branch: `openagent/${run.id}`,
      commit: async () => undefined,
      close: async () => {},
    };
  },
};

const note = {
  kind: "text",
  name: "Stand-in",
  text: "This step isn't built yet. Nothing was done.",
};

function stubStep(scenario: Scenario): StepHandler {
  return async ({ step, visit, run, workspace, signal }) => {
    const script = scenario.steps[step]?.[visit - 1] ?? ScriptedResult.parse({});
    const { delayMs, outputs, ...result } = script;
    // Without a user or a scenario to choose the mode, a run counts as a new feature.
    if (step === "intake" && !run.mode) result.decisions = { mode: "feature", ...result.decisions };
    const runner = fakeAgentRunner(
      StepResult.parse({ ...result, outputs: outputs.length > 0 ? outputs : [note] }),
      delayMs,
    );
    const task = {
      step,
      folder: workspace.folder,
      instructions: run.request,
      access: "read",
    } as const;
    return runner.run(task, signal);
  };
}

export function stubSteps(scenario: Scenario = { steps: {} }): StepHandlers {
  const stub = stubStep(scenario);
  return {
    intake: stub,
    spec: stub,
    investigate: stub,
    design: stub,
    split: stub,
    build: stub,
    "write-tests": stub,
    commands: stub,
    judge: stub,
    "test-the-tests": stub,
    review: stub,
    qa: stub,
    "check-whole": stub,
    finish: stub,
  } satisfies Record<WorkStep, StepHandler>;
}
