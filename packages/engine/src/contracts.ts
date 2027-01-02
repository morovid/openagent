import type { AgentActivity, Run, StepName, StepResult } from "@openagent/protocol";
import type { ProjectConfig } from "./project-config.ts";

/*
 * The parts of the engine that touch the outside world. The flow only knows these interfaces, so
 * each part can be replaced by a stand-in and tested alone.
 */

/** What an agent can be allowed to use. `web` searches the web. */
export type AgentTool = "read" | "search" | "edit" | "shell" | "web";

export interface AgentTask {
  step: StepName;
  /** The only folder the agent may work in. */
  folder: string;
  instructions: string;
  /** With `read`, the agent gets no tool that could change anything, whatever `tools` says. */
  access: "read" | "write";
  /** Everything the access allows, except the web, when missing. */
  tools?: AgentTool[];
  /** Sites its commands may reach, the containers it needs. The defaults apply when missing. */
  settings?: ProjectConfig;
  /** Sites the user allowed for this run, besides those of the project. */
  sites?: string[];
  /** `provider/model`. The runner's default applies when missing. */
  model?: string;
}

/** What the agent can turn to while it works. */
export interface AgentContact {
  report?: (activity: AgentActivity) => void;
  /** Asks the user to allow a site, and waits for the answer. Missing when no one can answer. */
  askForSite?: (site: string, reason: string) => Promise<boolean>;
}

export interface AgentRunner {
  /**
   * Resolves with a valid result. An agent without a usable verdict is a failed attempt. Rejects
   * only when aborted, once the agent and everything it started has ended.
   */
  run(task: AgentTask, signal: AbortSignal, contact?: AgentContact): Promise<StepResult>;
  /** Aborts all work and waits for it to end. */
  close(): Promise<void>;
}

export interface Workspace {
  folder: string;
  branch: string;
  /** Returns the commit id, or undefined when nothing changed. */
  commit(message: string): Promise<string | undefined>;
  /** Removes the folder and keeps the branch. */
  close(): Promise<void>;
}

export interface WorkspaceProvider {
  /**
   * Opens the run's workspace, creating it the first time. Build and Write tests open it at the
   * same time.
   */
  open(run: Run): Promise<Workspace>;
}

export interface BrowserSession {
  open(url: string): Promise<void>;
  /** A PNG image. */
  screenshot(): Promise<Uint8Array>;
  close(): Promise<void>;
}

export interface BrowserProvider {
  /** Starts a browser with a clean profile. */
  start(runId: string): Promise<BrowserSession>;
}

export interface RunEnding {
  name: "branch" | "pull-request" | "merge" | "deploy";
  finish(run: Run, workspace: Workspace): Promise<StepResult>;
}
