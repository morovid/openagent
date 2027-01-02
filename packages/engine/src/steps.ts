import type { AgentActivity, Increment, Run, StepResult } from "@openagent/protocol";
import type { Workspace } from "./contracts.ts";
import type { Feedback, WorkStep } from "./flow.ts";

export interface StepContext {
  run: Run;
  step: WorkStep;
  increment: Increment | undefined;
  /** Starts at 1 for each step in each increment. */
  attempt: number;
  /** How often this step has run in the whole run, including now. */
  visit: number;
  /** Why this step gets the work, oldest first. Empty the first time. */
  feedback: Feedback[];
  workspace: Workspace;
  /** Aborts when the run is stopped or the engine closes. */
  signal: AbortSignal;
  /** Sends what an agent is doing to whoever follows the run. */
  report: (activity: AgentActivity) => void;
  /** Sites the user allowed for this run so far. */
  sites: string[];
  /** Asks the user to allow a site for the rest of the run, and waits for the answer. */
  askForSite: (site: string, reason: string) => Promise<boolean>;
}

/** Does the work of one step. A thrown error counts as a failed attempt of the same step. */
export type StepHandler = (context: StepContext) => Promise<StepResult>;

export type StepHandlers = Record<WorkStep, StepHandler>;
