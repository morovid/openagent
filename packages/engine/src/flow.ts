import type {
  Answer,
  Decisions,
  Increment,
  Question,
  RunMode,
  StepName,
  StepResult,
} from "@openagent/protocol";

/*
 * The rules of the flow, without running anything: given where a run is and what just happened,
 * where does it go next?
 */

export const attemptsPerCheck = 5;

/** Steps done by an agent or a command. The other two, approve and decide, are the user's. */
export type WorkStep = Exclude<StepName, "approve" | "decide">;

export interface Feedback {
  from: StepName | "user";
  reason: string;
}

/** Work for one step, and why it gets it, oldest reason first. */
export interface Task {
  step: WorkStep;
  feedback: Feedback[];
}

interface Pending {
  question: Question;
  /** The work that led to the question. */
  about: Task | undefined;
  /** What to do when the user raises the limit. */
  onContinue: Task[];
}

export interface FlowState {
  mode: RunMode | undefined;
  small: boolean;
  /** Step executions so far, in total and per step. */
  executions: number;
  visits: Partial<Record<StepName, number>>;
  /** Attempts so far, by step and increment. */
  attempts: Record<string, number>;
  /** Reasons of the failures that count towards the limit, by step and increment. */
  failures: Record<string, string[]>;
  /** Limits that the user raised, by step and increment. */
  limits: Record<string, number>;
  increments: Increment[];
  /** Position of the increment being worked on. */
  current: number;
  incrementsCreated: number;
  /** The next work. Two tasks, always Build and Write tests, are done side by side. */
  todo: Task[];
  questionsAsked: number;
  /** Questions for the user, asked one by one. Work goes on after the last answer. */
  pending: Pending[];
  ended: "finished" | "stopped" | undefined;
}

export function initialState(mode: RunMode | undefined): FlowState {
  return {
    mode,
    small: false,
    executions: 0,
    visits: {},
    attempts: {},
    failures: {},
    limits: {},
    increments: [],
    current: 0,
    incrementsCreated: 0,
    todo: [{ step: "intake", feedback: [] }],
    questionsAsked: 0,
    pending: [],
    ended: undefined,
  };
}

const incrementSteps: ReadonlySet<StepName> = new Set<StepName>([
  "build",
  "write-tests",
  "commands",
  "judge",
  "test-the-tests",
  "review",
  "qa",
]);

/**
 * Where failed work may go. The first entry is the default. A step that isn't listed, or that
 * names itself, tries again.
 */
const returns: Partial<Record<WorkStep, WorkStep[]>> = {
  commands: ["build", "judge", "write-tests"],
  judge: ["build", "write-tests"],
  "test-the-tests": ["write-tests", "build"],
  review: ["build", "write-tests"],
  qa: ["build"],
  "check-whole": ["build"],
};

const stepLabels: Record<StepName, string> = {
  intake: "Intake",
  spec: "Spec",
  investigate: "Investigate bug",
  design: "UI/UX options",
  approve: "Approval",
  split: "Split into increments",
  build: "Build",
  "write-tests": "Write tests",
  commands: "Run commands and tests",
  judge: "Judge",
  "test-the-tests": "Test the tests",
  review: "Review",
  qa: "QA",
  "check-whole": "Check the whole",
  decide: "Final decision",
  finish: "Finish",
};

/** The increment a step works on, if it belongs to one. */
export function incrementFor(state: FlowState, step: StepName): Increment | undefined {
  return incrementSteps.has(step) ? state.increments[state.current] : undefined;
}

const keyFor = (state: FlowState, step: StepName) =>
  `${incrementFor(state, step)?.id ?? ""}/${step}`;

/** Counts one execution of a step. */
export function beginStep(state: FlowState, step: WorkStep) {
  const key = keyFor(state, step);
  const execution = state.executions + 1;
  const visit = (state.visits[step] ?? 0) + 1;
  const attempt = (state.attempts[key] ?? 0) + 1;
  return {
    execution,
    visit,
    attempt,
    state: {
      ...state,
      executions: execution,
      visits: { ...state.visits, [step]: visit },
      attempts: { ...state.attempts, [key]: attempt },
    },
  };
}

/** The gate: the results of all tasks that were to do go through here. */
export function advance(state: FlowState, results: StepResult[]): FlowState {
  let next: FlowState = { ...state, todo: [] };
  for (const [index, task] of state.todo.entries()) {
    const result = results[index];
    if (!result) throw new Error(`The result of ${task.step} is missing`);
    next = settle(next, task, result);
  }
  // Only Build and Write tests leave nothing behind. Once both are done, the checks start.
  const idle = next.todo.length === 0 && next.pending.length === 0 && !next.ended;
  return idle ? go(next, "commands") : next;
}

function settle(state: FlowState, task: Task, result: StepResult): FlowState {
  switch (result.verdict) {
    case "pass":
      return pass(state, task, result.decisions ?? {});
    case "unclear":
      return ask(
        state,
        {
          step: task.step,
          kind: "clarification",
          text: result.reason,
          options: [],
          allowsText: true,
        },
        task,
      );
    case "fail":
      return fail(state, task, result.reason, result.returnTo);
  }
}

function pass(state: FlowState, task: Task, decisions: Decisions): FlowState {
  switch (task.step) {
    case "intake": {
      // A mode chosen by the user wins.
      const mode = state.mode ?? decisions.mode;
      if (!mode) return fail(state, task, "Intake must decide the mode of the run", undefined);
      return specify({ ...state, mode, small: decisions.small ?? false }, []);
    }
    case "spec":
    case "investigate":
      if (decisions.changesInterface) return go(state, "design");
      return (decisions.needsApproval ?? !state.small) ? askApproval(state) : startWork(state);
    case "design":
      return askApproval(state);
    case "split":
      return startIncrements(state, decisions.increments ?? ["The whole change"]);
    case "build":
    case "write-tests":
      return state;
    case "commands":
      return go(state, "test-the-tests");
    case "judge":
      // Nothing is wrong, so the commands decide again.
      return go(state, "commands");
    case "test-the-tests":
      return go(state, "review");
    case "review":
      return go(state, "qa");
    case "qa":
      return finishIncrement(state);
    case "check-whole":
      return ask(state, {
        step: "decide",
        kind: "final-decision",
        text: "The change is ready. Test it, then accept it or say what should change.",
        options: [{ id: "accept", label: "Accept" }],
        allowsText: true,
      });
    case "finish":
      return { ...state, ended: "finished" };
  }
}

/** Adds work. Work can come back after its increment was verified, which makes it active again. */
function assign(state: FlowState, tasks: Task[]): FlowState {
  const next = { ...state, todo: [...state.todo, ...tasks] };
  return tasks.some(({ step }) => incrementSteps.has(step)) ? setIncrement(next, "active") : next;
}

const go = (state: FlowState, step: WorkStep, feedback: Feedback[] = []) =>
  assign(state, [{ step, feedback }]);

const buildAndTest = (state: FlowState, feedback: Feedback[]) =>
  assign(state, [
    { step: "build", feedback },
    { step: "write-tests", feedback },
  ]);

const specify = (state: FlowState, feedback: Feedback[]) =>
  go(state, state.mode === "bug" ? "investigate" : "spec", feedback);

function askApproval(state: FlowState): FlowState {
  return ask(state, {
    step: "approve",
    kind: "approval",
    text: "Approve this before it is built, or say what should change.",
    options: [{ id: "approve", label: "Approve" }],
    allowsText: true,
  });
}

function startWork(state: FlowState): FlowState {
  return state.small ? startIncrements(state, ["The whole change"]) : go(state, "split");
}

function startIncrements(state: FlowState, titles: string[]): FlowState {
  const increments = titles.map(
    (title, index): Increment => ({
      id: `i${state.incrementsCreated + index + 1}`,
      title,
      status: "pending",
    }),
  );
  const incrementsCreated = state.incrementsCreated + increments.length;
  return buildAndTest({ ...state, increments, incrementsCreated, current: 0 }, []);
}

function finishIncrement(state: FlowState): FlowState {
  const verified = setIncrement(state, "verified");
  const current = state.current + 1;
  return current < state.increments.length
    ? buildAndTest({ ...verified, current }, [])
    : go(verified, "check-whole");
}

function setIncrement(state: FlowState, status: Increment["status"]): FlowState {
  return {
    ...state,
    increments: state.increments.map((increment, index) =>
      index === state.current ? { ...increment, status } : increment,
    ),
  };
}

function fail(
  state: FlowState,
  task: Task,
  reason: string,
  returnTo: StepName | undefined,
): FlowState {
  const { step } = task;
  const targets = returns[step] ?? [];
  const target =
    returnTo === step ? step : (targets.find((name) => name === returnTo) ?? targets[0] ?? step);
  const retry = target === step;
  const failure: Feedback = { from: step, reason };
  // A retry still needs the reason it got the work, and the judge passes on what it judged.
  const feedback = retry || step === "judge" ? [...task.feedback, failure] : [failure];
  const next: Task[] = [{ step: target, feedback }];
  // A break found by QA also gets a regression test.
  if (step === "qa" && !retry) next.push({ step: "write-tests", feedback });
  // Naming the side that is wrong is the judge's job. The failed command already counts.
  if (step === "judge" && !retry) return assign(state, next);

  const key = keyFor(state, step);
  const reasons = [...(state.failures[key] ?? []), reason];
  const failed = { ...state, failures: { ...state.failures, [key]: reasons } };
  // Repeating a push or a deploy on its own could do harm, so the user decides each time.
  const limit = step === "finish" ? reasons.length : (state.limits[key] ?? attemptsPerCheck);
  if (reasons.length < limit) return assign(failed, next);

  return ask(
    failed,
    {
      step,
      kind: "limit-reached",
      text: limitReport(stepLabels[step], incrementFor(state, step), reasons),
      options: [
        {
          id: "continue",
          label: step === "finish" ? "Try again" : `Try ${attemptsPerCheck} more times`,
        },
        { id: "change-spec", label: "Change the spec" },
        { id: "stop", label: "Stop the run" },
      ],
      allowsText: true,
    },
    task,
    next,
  );
}

function limitReport(label: string, increment: Increment | undefined, reasons: string[]): string {
  const where = increment ? ` in "${increment.title}"` : "";
  const times = reasons.length === 1 ? "once" : `${reasons.length} times`;
  const latest = reasons.slice(-attemptsPerCheck);
  const first = reasons.length - latest.length + 1;
  const lines = latest.map((reason, index) => `${first + index}. ${shorten(reason)}`);
  return `${label} failed ${times}${where}.\n\n${lines.join("\n")}`;
}

const shorten = (text: string) => (text.length > 300 ? `${text.slice(0, 299)}…` : text);

function ask(
  state: FlowState,
  question: Omit<Question, "id">,
  about?: Task,
  onContinue: Task[] = [],
): FlowState {
  const questionsAsked = state.questionsAsked + 1;
  const pending = { question: { id: `q${questionsAsked}`, ...question }, about, onContinue };
  return { ...state, questionsAsked, pending: [...state.pending, pending] };
}

/** Continues after the user answered the first pending question. */
export function resume(state: FlowState, answer: Answer): FlowState {
  const [first, ...pending] = state.pending;
  if (!first) throw new Error("The run has no pending question");
  const { question, about, onContinue } = first;
  const answered: FlowState = { ...state, pending };
  const said: Feedback[] = answer.text ? [{ from: "user", reason: answer.text }] : [];

  switch (question.kind) {
    case "approval":
      return answer.optionId === "approve" ? startWork(answered) : specify(answered, said);

    case "clarification":
      if (!about) throw new Error("A clarification must belong to a task");
      return go(answered, about.step, [
        ...about.feedback,
        { from: question.step, reason: question.text },
        ...said,
      ]);

    case "final-decision":
      if (answer.optionId === "accept") return go(answered, "finish");
      // The user asked for something new, so earlier failures no longer count.
      return buildAndTest({ ...answered, failures: {}, limits: {} }, said);

    case "limit-reached": {
      if (answer.optionId === "stop") return { ...answered, ended: "stopped" };
      if (answer.optionId === "continue") {
        const key = keyFor(state, question.step);
        const limit = (state.failures[key]?.length ?? 0) + attemptsPerCheck;
        return assign(
          { ...answered, limits: { ...state.limits, [key]: limit } },
          onContinue.map((task) => ({ ...task, feedback: [...task.feedback, ...said] })),
        );
      }
      // Everything after the spec starts over, also work and questions of the other task.
      const cleared: FlowState = {
        ...answered,
        failures: {},
        limits: {},
        increments: [],
        current: 0,
        todo: [],
        pending: [],
      };
      return specify(cleared, [{ from: question.step, reason: question.text }, ...said]);
    }
  }
}
