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

/** Where work goes, and what it takes along. */
interface Route {
  goto: WorkStep;
  /** Steps still to do before the checks of this increment start. */
  todo: WorkStep[];
  feedback: Feedback[];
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
  todo: WorkStep[];
  /** For the next step: why it gets this work. */
  feedback: Feedback[];
  questionsAsked: number;
  pending: { question: Question; onContinue?: Route } | undefined;
}

export interface Move {
  goto: WorkStep | "wait" | "finished" | "stopped";
  state: FlowState;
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
    todo: [],
    feedback: [],
    questionsAsked: 0,
    pending: undefined,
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

/** The gate: every step's result goes through here. */
export function advance(state: FlowState, step: WorkStep, result: StepResult): Move {
  switch (result.verdict) {
    case "pass":
      return pass(state, step, result.decisions ?? {});
    case "unclear":
      return ask(state, {
        step,
        kind: "clarification",
        text: result.reason,
        options: [],
        allowsText: true,
      });
    case "fail":
      return fail(state, step, result.reason, result.returnTo);
  }
}

function pass(before: FlowState, step: WorkStep, decisions: Decisions): Move {
  const state: FlowState = { ...before, feedback: [] };
  switch (step) {
    case "intake": {
      // A mode chosen by the user wins.
      const mode = state.mode ?? decisions.mode;
      if (!mode) return fail(before, step, "Intake must decide the mode of the run", undefined);
      return specify({ ...state, mode, small: decisions.small ?? false });
    }
    case "spec":
    case "investigate":
      if (decisions.changesInterface) return { goto: "design", state };
      return (decisions.needsApproval ?? !state.small) ? askApproval(state) : startWork(state);
    case "design":
      return askApproval(state);
    case "split":
      return startIncrements(state, decisions.increments ?? ["The whole change"]);
    case "build":
    case "write-tests": {
      const [next, ...todo] = state.todo;
      // Steps that share the work share the feedback too.
      if (next) return { goto: next, state: { ...state, todo, feedback: before.feedback } };
      return { goto: "commands", state };
    }
    case "commands":
      return { goto: "test-the-tests", state };
    case "judge":
      // Nothing is wrong, so the commands decide again.
      return { goto: "commands", state };
    case "test-the-tests":
      return { goto: "review", state };
    case "review":
      return { goto: "qa", state };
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
      return { goto: "finished", state };
  }
}

function specify(state: FlowState): Move {
  return { goto: state.mode === "bug" ? "investigate" : "spec", state };
}

function askApproval(state: FlowState): Move {
  return ask(state, {
    step: "approve",
    kind: "approval",
    text: "Approve this before it is built, or say what should change.",
    options: [{ id: "approve", label: "Approve" }],
    allowsText: true,
  });
}

function startWork(state: FlowState): Move {
  return state.small ? startIncrements(state, ["The whole change"]) : { goto: "split", state };
}

function startIncrements(state: FlowState, titles: string[]): Move {
  const increments = titles.map(
    (title, index): Increment => ({
      id: `i${state.incrementsCreated + index + 1}`,
      title,
      status: "pending",
    }),
  );
  return startIncrement(
    { ...state, increments, incrementsCreated: state.incrementsCreated + increments.length },
    0,
  );
}

function startIncrement(state: FlowState, current: number): Move {
  return follow(setIncrement({ ...state, current }, "active"), {
    goto: "build",
    todo: ["write-tests"],
    feedback: [],
  });
}

function finishIncrement(state: FlowState): Move {
  const verified = setIncrement(state, "verified");
  const next = state.current + 1;
  return next < state.increments.length
    ? startIncrement(verified, next)
    : { goto: "check-whole", state: verified };
}

function setIncrement(state: FlowState, status: Increment["status"]): FlowState {
  return {
    ...state,
    increments: state.increments.map((increment, index) =>
      index === state.current ? { ...increment, status } : increment,
    ),
  };
}

function follow(state: FlowState, { goto, todo, feedback }: Route): Move {
  const next = { ...state, todo, feedback, pending: undefined };
  // Work can come back from the final check, after its increment was verified.
  return { goto, state: incrementSteps.has(goto) ? setIncrement(next, "active") : next };
}

function fail(
  state: FlowState,
  step: WorkStep,
  reason: string,
  returnTo: StepName | undefined,
): Move {
  const targets = returns[step] ?? [];
  const goto =
    returnTo === step
      ? step
      : (targets.find((target) => target === returnTo) ?? targets[0] ?? step);
  const retry = goto === step;
  const feedback: Feedback = { from: step, reason };
  const route: Route = {
    goto,
    // A break found by QA also gets a regression test.
    todo: retry ? state.todo : step === "qa" ? ["write-tests"] : [],
    // A retry still needs the reason it got the work, and the judge passes on what it judged.
    feedback: retry || step === "judge" ? [...state.feedback, feedback] : [feedback],
  };
  // Naming the side that is wrong is the judge's job. The failed command already counts.
  if (step === "judge" && !retry) return follow(state, route);

  const key = keyFor(state, step);
  const reasons = [...(state.failures[key] ?? []), reason];
  const failed = { ...state, failures: { ...state.failures, [key]: reasons } };
  // Repeating a push or a deploy on its own could do harm, so the user decides each time.
  const limit = step === "finish" ? reasons.length : (state.limits[key] ?? attemptsPerCheck);
  if (reasons.length < limit) return follow(failed, route);

  const increment = incrementFor(state, step);
  return ask(
    failed,
    {
      step,
      kind: "limit-reached",
      text: limitReport(stepLabels[step], increment, reasons),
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
    route,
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

function ask(state: FlowState, question: Omit<Question, "id">, onContinue?: Route): Move {
  const questionsAsked = state.questionsAsked + 1;
  const pending: FlowState["pending"] = { question: { id: `q${questionsAsked}`, ...question } };
  if (onContinue) pending.onContinue = onContinue;
  return { goto: "wait", state: { ...state, questionsAsked, pending } };
}

/** Continues after the user answered the pending question. */
export function resume(state: FlowState, answer: Answer): Move {
  if (!state.pending) throw new Error("The run has no pending question");
  const { question, onContinue } = state.pending;
  const answered: FlowState = { ...state, pending: undefined };
  const said: Feedback[] = answer.text ? [{ from: "user", reason: answer.text }] : [];

  switch (question.kind) {
    case "approval":
      if (answer.optionId === "approve") return startWork({ ...answered, feedback: [] });
      return specify({ ...answered, feedback: said });

    case "clarification":
      return {
        goto: question.step as WorkStep,
        state: {
          ...answered,
          feedback: [...state.feedback, { from: question.step, reason: question.text }, ...said],
        },
      };

    case "final-decision": {
      if (answer.optionId === "accept") return { goto: "finish", state: answered };
      // The user asked for something new, so earlier failures no longer count.
      const fresh = { ...answered, failures: {}, limits: {} };
      return follow(fresh, { goto: "build", todo: ["write-tests"], feedback: said });
    }

    case "limit-reached": {
      if (answer.optionId === "stop") return { goto: "stopped", state: answered };
      if (answer.optionId === "continue" && onContinue) {
        const key = keyFor(state, question.step);
        const limit = (state.failures[key]?.length ?? 0) + attemptsPerCheck;
        return follow(
          { ...answered, limits: { ...state.limits, [key]: limit } },
          { ...onContinue, feedback: [...onContinue.feedback, ...said] },
        );
      }
      return specify({
        ...answered,
        failures: {},
        limits: {},
        increments: [],
        current: 0,
        todo: [],
        feedback: [{ from: question.step, reason: question.text }, ...said],
      });
    }
  }
}
