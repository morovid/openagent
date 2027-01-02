import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Annotation, Command, END, interrupt, START, StateGraph } from "@langchain/langgraph";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { type Answer, type Run, StepResult } from "@openagent/protocol";
import { z } from "zod";
import type { WorkspaceProvider } from "./contracts.ts";
import {
  advance,
  beginStep,
  type FlowState,
  incrementFor,
  initialState,
  resume,
  type Task,
  type WorkStep,
} from "./flow.ts";
import { RejectedEvent } from "./run-state.ts";
import type { StepHandlers } from "./steps.ts";
import { privateFile, type RunStore } from "./store.ts";

/** The node that does more than one task at once. */
const sideBySide = "build-and-tests";

const FlowChannel = Annotation.Root({
  runId: Annotation<string>,
  flow: Annotation<FlowState>,
});
type FlowChannel = typeof FlowChannel.State;

export interface RunnerOptions {
  home: string;
  store: RunStore;
  steps: StepHandlers;
  workspaces: WorkspaceProvider;
  /** Ends what else belongs to a run, before the run itself ends. */
  beforeEnd?: (runId: string) => Promise<void>;
}

/**
 * Drives runs through the flow. LangGraph saves the position after every step. The event log says
 * what already happened, so a step or question that was saved before a crash isn't repeated.
 */
export class Runner {
  readonly #options: RunnerOptions;
  readonly #checkpoints: SqliteSaver;
  readonly #graph: ReturnType<Runner["compile"]>;
  readonly #active = new Map<string, { abort: AbortController; done: Promise<void> }>();
  #closed = false;

  constructor(options: RunnerOptions) {
    this.#options = options;
    this.#checkpoints = SqliteSaver.fromConnString(privateFile(options.home, "flow.db"));
    this.#graph = this.compile();
  }

  private compile() {
    const steps = Object.keys(this.#options.steps) as WorkStep[];
    const graph = new StateGraph(FlowChannel);
    const ends = [...steps, sideBySide, "wait", END];
    for (const node of [...steps, sideBySide]) graph.addNode(node, this.#workNode, { ends });
    graph.addNode("wait", this.#waitNode, { ends });
    // The type only knows nodes added in one chain.
    (graph as unknown as { addEdge(from: string, to: string): void }).addEdge(START, "intake");
    return graph.compile({ checkpointer: this.#checkpoints });
  }

  /** Does everything that is to do, at the same time, and waits for all of it. */
  readonly #workNode = async ({ runId, flow }: FlowChannel) => {
    let state = flow;
    // Numbered before any of them runs, so that a repeat after a crash finds the same numbers.
    const begun = flow.todo.map((task) => {
      const step = beginStep(state, task.step);
      state = step.state;
      return { task, ...step };
    });
    const settled = await Promise.allSettled(
      begun.map(
        async (step) =>
          this.#options.store.findResult(runId, step.execution) ??
          (await this.#execute(runId, flow, step)),
      ),
    );
    const results = settled.map((outcome) => {
      if (outcome.status === "rejected") throw outcome.reason;
      return outcome.value;
    });
    return this.#move(runId, advance(state, results));
  };

  async #execute(
    runId: string,
    flow: FlowState,
    { task, execution, attempt, visit }: ReturnType<typeof beginStep> & { task: Task },
  ): Promise<StepResult> {
    const { step, feedback } = task;
    const { store, steps, workspaces } = this.#options;
    const signal = this.#signal(runId);
    signal.throwIfAborted();
    const increment = incrementFor(flow, step);
    const details = {
      step,
      attempt,
      execution,
      ...(increment ? { incrementId: increment.id } : {}),
    };
    store.append(runId, { type: "step.started", ...details });
    const startedAt = performance.now();
    let result: StepResult;
    let working = true;
    try {
      const run = this.#run(runId);
      const work = workspaces.open(run).then((workspace) =>
        steps[step]({
          run,
          step,
          increment,
          attempt,
          visit,
          feedback,
          workspace,
          signal,
          report: (activity) => {
            if (working && !signal.aborted) {
              store.append(runId, { type: "step.activity", ...details, activity });
            }
          },
          sites: run.siteRequests
            .filter(({ status }) => status === "allowed")
            .map(({ site }) => site),
          askForSite: (site, reason) => this.#askForSite(runId, step, site, reason, signal),
        }),
      );
      const parsed = StepResult.safeParse(await untilAborted(work, signal));
      result = parsed.success
        ? parsed.data
        : crashed(step, `an invalid result:\n${z.prettifyError(parsed.error)}`);
    } catch (error) {
      signal.throwIfAborted();
      result = crashed(step, error instanceof Error ? error.message : String(error));
    } finally {
      working = false;
    }
    // A stop that came with the result wins. Nothing may follow it in the log.
    signal.throwIfAborted();
    store.append(runId, {
      type: "step.finished",
      ...details,
      durationMs: Math.round(performance.now() - startedAt),
      result,
    });
    return result;
  }

  /**
   * Each site is asked for once per run, also when two agents want it or the engine restarts while
   * the user thinks about it.
   */
  async #askForSite(
    runId: string,
    step: WorkStep,
    site: string,
    reason: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const { store } = this.#options;
    const find = () => this.#run(runId).siteRequests.find((request) => request.site === site);
    signal.throwIfAborted();
    if (!find()) {
      const request = { id: randomUUID(), step, site, reason };
      store.append(runId, { type: "site.requested", request });
    }
    const decided = Promise.withResolvers<boolean>();
    const check = () => {
      const status = find()?.status;
      if (status !== "open") decided.resolve(status === "allowed");
    };
    const abort = () => decided.reject(signal.reason);
    const stopListening = store.onEvent(check);
    signal.addEventListener("abort", abort, { once: true });
    try {
      check();
      return await decided.promise;
    } finally {
      stopListening();
      signal.removeEventListener("abort", abort);
    }
  }

  readonly #waitNode = async ({ runId, flow }: FlowChannel) => {
    const { store } = this.#options;
    const question = flow.pending[0]?.question;
    if (!question) throw new Error("The run waits without a question");
    const answer = store.findAnswer(runId, question.id);
    if (!answer) {
      if (this.#run(runId).question?.id !== question.id) {
        store.append(runId, { type: "question.asked", question });
      }
      // Leaves the graph here. The node runs again from its start once there is an answer.
      return interrupt(question.id);
    }
    return this.#move(runId, resume(flow, answer));
  };

  /** Records what changed for the user, then tells LangGraph where to go. */
  async #move(runId: string, state: FlowState) {
    const { store } = this.#options;
    const run = this.#run(runId);
    if (state.mode && state.mode !== run.mode) {
      store.append(runId, { type: "run.mode-chosen", mode: state.mode });
    }
    if (!isDeepStrictEqual(state.increments, run.increments)) {
      store.append(runId, { type: "increments.changed", increments: state.increments });
    }
    if (state.ended) {
      await this.#options.beforeEnd?.(runId);
      store.append(runId, { type: `run.${state.ended}` });
    }
    return new Command({ goto: nextNode(state), update: { flow: state } });
  }

  start(runId: string): Run {
    this.#options.store.append(runId, { type: "run.started" });
    this.#drive(runId);
    return this.#run(runId);
  }

  answer(runId: string, answer: Answer): Run {
    this.#options.store.append(runId, { type: "question.answered", answer });
    this.#drive(runId);
    return this.#run(runId);
  }

  async stop(runId: string): Promise<Run> {
    const active = this.#active.get(runId);
    active?.abort.abort(new Error("The run was stopped"));
    await active?.done;
    await this.#options.beforeEnd?.(runId);
    this.#options.store.append(runId, { type: "run.stopped" });
    await this.#cleanUp(runId);
    return this.#run(runId);
  }

  /** Continues runs that were interrupted when the engine last closed or crashed. */
  resumeAll(): void {
    for (const run of this.#options.store.listRuns()) {
      if (run.status === "running") this.#drive(run.id);
    }
  }

  /** Interrupts all work. The runs continue at the next start. */
  async close(): Promise<void> {
    this.#closed = true;
    for (const { abort } of this.#active.values()) abort.abort(new Error("The engine is closing"));
    await Promise.all([...this.#active.values()].map(({ done }) => done));
    this.#checkpoints.db.close();
  }

  #drive(runId: string): void {
    if (this.#closed) return;
    // An answer can arrive just before the previous drive has left the graph.
    const previous = this.#active.get(runId)?.done ?? Promise.resolve();
    const entry = { abort: new AbortController(), done: Promise.resolve() };
    this.#active.set(runId, entry);
    entry.done = previous
      .then(() => this.#continue(runId))
      .catch((error: unknown) => {
        if (!entry.abort.signal.aborted) console.error(`Run ${runId} was interrupted:`, error);
      })
      .finally(() => {
        if (this.#active.get(runId) === entry) this.#active.delete(runId);
      });
  }

  async #continue(runId: string): Promise<void> {
    this.#signal(runId).throwIfAborted();
    const config = {
      configurable: { thread_id: runId },
      durability: "sync" as const,
      recursionLimit: 100_000,
    };
    const saved = await this.#checkpoints.getTuple(config);
    await this.#graph.invoke(
      saved ? null : { runId, flow: initialState(this.#run(runId).mode) },
      config,
    );
    await this.#cleanUp(runId);
  }

  async #cleanUp(runId: string): Promise<void> {
    const run = this.#run(runId);
    if (run.status !== "finished" && run.status !== "stopped") return;
    await (await this.#options.workspaces.open(run)).close();
  }

  #run(runId: string): Run {
    const run = this.#options.store.getRun(runId);
    if (!run) throw new RejectedEvent(`Run ${runId} does not exist`);
    return run;
  }

  #signal(runId: string): AbortSignal {
    const active = this.#active.get(runId);
    if (!active) throw new Error(`Run ${runId} is not active`);
    return active.abort.signal;
  }
}

function nextNode({ ended, pending, todo }: FlowState): string {
  if (ended) return END;
  if (pending.length > 0) return "wait";
  const [first, second] = todo;
  if (!first) throw new Error("The run has nothing left to do");
  return second ? sideBySide : first.step;
}

const crashed = (step: WorkStep, problem: string): StepResult => ({
  verdict: "fail",
  reason: `The step itself failed: ${problem}`,
  returnTo: step,
  outputs: [],
  usage: { reported: false },
});

/** How long aborted work may take to clean up, such as ending an agent's processes. */
const cleanUpMs = 4000;

/** Doesn't wait forever for work that ignores the signal. */
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = Promise.withResolvers<never>();
  let timer: NodeJS.Timeout | undefined;
  const abort = () => {
    timer = setTimeout(() => aborted.reject(signal.reason), cleanUpMs);
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([work, aborted.promise]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
