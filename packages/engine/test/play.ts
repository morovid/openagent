import type { Answer, Event, Run } from "@openagent/protocol";
import type { z } from "zod";
import { answerRun, createRun, fetchRun, followEvents, startRun } from "../src/client.ts";
import type { RunningEngine } from "../src/engine.ts";
import { Scenario } from "../src/stubs.ts";

export const scenario = (steps: z.input<typeof Scenario>["steps"]) => Scenario.parse({ steps });

type Reply = Omit<Answer, "questionId">;

export const approve: Reply = { optionId: "approve" };
export const accept: Reply = { optionId: "accept" };

/** Waits until the run asks something or ends. Pass the last event seen to wait for a later one. */
export async function settled(
  { connection }: Pick<RunningEngine, "connection">,
  runId: string,
  after = 0,
): Promise<Run> {
  const abort = new AbortController();
  for await (const { body } of followEvents(connection, { runId, after, signal: abort.signal })) {
    if (["question.asked", "run.finished", "run.stopped"].includes(body.type)) break;
  }
  abort.abort();
  return fetchRun(connection, runId);
}

export const eventsOf = (engine: RunningEngine, runId: string): Event[] =>
  engine.store.listEvents({ after: 0, runId });

/** Answers questions in turn until none are left, then returns the run as it stands. */
export async function reply(engine: RunningEngine, run: Run, replies: Reply[]): Promise<Run> {
  let current = run;
  for (const next of replies) {
    const { question } = current;
    if (!question) throw new Error(`Nothing to answer, the run has ${current.status}`);
    const after = eventsOf(engine, run.id).at(-1)?.seq ?? 0;
    await answerRun(engine.connection, run.id, { questionId: question.id, ...next });
    current = await settled(engine, run.id, after);
  }
  return current;
}

export async function play(
  engine: RunningEngine,
  replies: Reply[],
  details: { mode?: Run["mode"] } = {},
): Promise<Run> {
  const run = await createRun(engine.connection, {
    project: "/work/notes",
    request: "Add search",
    ...details,
  });
  await startRun(engine.connection, run.id);
  return reply(engine, await settled(engine, run.id), replies);
}

/** The path a run took, read from its events alone. Questions appear as `?step`. */
export function pathOf(events: Event[]): string[] {
  return events.flatMap(({ body }) => {
    if (body.type === "step.finished") return [body.step];
    if (body.type === "question.asked") return [`?${body.question.step}`];
    return [];
  });
}
