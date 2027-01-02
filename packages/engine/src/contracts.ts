import type { AgentActivity, Run, StepName, StepResult } from "@openagent/protocol";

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
  /** Sites its commands may reach, besides the package registries. See `readProjectConfig`. */
  sites?: string[];
  /** `provider/model`. The runner's default applies when missing. */
  model?: string;
}

export interface AgentRunner {
  /**
   * Resolves with a valid result. An agent without a usable verdict is a failed attempt. Rejects
   * only when aborted, once the agent and everything it started has ended.
   */
  run(
    task: AgentTask,
    signal: AbortSignal,
    report?: (activity: AgentActivity) => void,
  ): Promise<StepResult>;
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

export interface ServiceDescription {
  name: string;
  image: string;
  environment: Record<string, string>;
  ports: number[];
  /** Run inside the service. It is ready once this exits with 0. */
  readyCommand?: string[];
}

export interface RunningService {
  name: string;
  host: string;
  /** The reachable port for each port in the description. */
  ports: Record<number, number>;
}

export interface ServiceProvider {
  /** Resolves when all services are ready. On failure nothing is left running. */
  start(
    runId: string,
    services: ServiceDescription[],
    signal: AbortSignal,
  ): Promise<{ services: RunningService[]; stop(): Promise<void> }>;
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
