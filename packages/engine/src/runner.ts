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
  type Move,
  resume,
  type WorkStep,
} from "./flow.ts";
import { RejectedEvent } from "./run-state.ts";
import type { StepHandlers } from "./steps.ts";
import { privateFile, type RunStore } from "./store.ts";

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
    const nodes = steps.map((step) => [step, this.#stepNode(step)] as const);
    const graph = new StateGraph(FlowChannel);
    for (const [step, node] of nodes) graph.addNode(step, node, { ends: [...steps, "wait", END] });
    graph.addNode("wait", this.#waitNode, { ends: [...steps, END] });
    // The type only knows nodes added in one chain.
    (graph as unknown as { addEdge(from: string, to: string): void }).addEdge(START, "intake");
    return graph.compile({ checkpointer: this.#checkpoints });
  }

  #stepNode(step: WorkStep) {
    return async ({ runId, flow }: FlowChannel) => {
      const begun = beginStep(flow, step);
      const result =
        this.#options.store.findResult(runId, begun.execution) ??
        (await this.#execute(runId, step, flow, begun));
      return this.#move(runId, advance(begun.state, step, result));
    };
  }

  async #execute(
    runId: string,
    step: WorkStep,
    flow: FlowState,
    { execution, attempt, visit }: ReturnType<typeof beginStep>,
  ): Promise<StepResult> {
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
    try {
      const run = this.#run(runId);
      const work = workspaces.open(run).then((workspace) =>
        steps[step]({
          run,
          step,
          increment,
          attempt,
          visit,
          feedback: flow.feedback,
          workspace,
          signal,
        }),
      );
      const parsed = StepResult.safeParse(await untilAborted(work, signal));
      result = parsed.success
        ? parsed.data
        : crashed(step, `an invalid result:\n${z.prettifyError(parsed.error)}`);
    } catch (error) {
      signal.throwIfAborted();
      result = crashed(step, error instanceof Error ? error.message : String(error));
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

  readonly #waitNode = async ({ runId, flow }: FlowChannel) => {
    const { store } = this.#options;
    const question = flow.pending?.question;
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
  #move(runId: string, { goto, state }: Move) {
    const { store } = this.#options;
    const run = this.#run(runId);
    if (state.mode && state.mode !== run.mode) {
      store.append(runId, { type: "run.mode-chosen", mode: state.mode });
    }
    if (!isDeepStrictEqual(state.increments, run.increments)) {
      store.append(runId, { type: "increments.changed", increments: state.increments });
    }
    const ended = goto === "finished" || goto === "stopped";
    if (ended) store.append(runId, { type: `run.${goto}` });
    return new Command({ goto: ended ? END : goto, update: { flow: state } });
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

const crashed = (step: WorkStep, problem: string): StepResult => ({
  verdict: "fail",
  reason: `The step itself failed: ${problem}`,
  returnTo: step,
  outputs: [],
  usage: { reported: false },
});

/** Doesn't wait for work that ignores the signal. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
