import type {
  AgentActivity,
  BrowserAction,
  BrowserInput,
  BrowserView,
  EventBody,
  Run,
  StepName,
  StepResult,
} from "@openagent/protocol";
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

/** What happens in a browser, told as it happens. */
export interface BrowserObserver {
  /** Something worth saving with the run. */
  record(entry: BrowserRecord): void;
  /** It closed without being asked to. */
  ended(reason: string): void;
}

export type BrowserRecord = Extract<
  EventBody,
  { type: "browser.console" | "browser.request-failed" }
>;

export interface BrowserPicture {
  view: BrowserView;
  /** A JPEG image. Missing when only the view changed. */
  picture?: Uint8Array;
}

export interface BrowserSession {
  /** Lets its pages use one more site, such as `example.com` or `localhost:3000`. */
  allow(site: string): void;
  open(url: string): Promise<void>;
  /** For scripts and agents. Waits while the user is in control. */
  act(action: Exclude<BrowserAction, { kind: "screenshot" }>): Promise<void>;
  /** For the user's own hands. Rejects unless the user is in control. */
  input(inputs: BrowserInput[]): Promise<void>;
  takeOver(takenOver: boolean): void;
  view(): BrowserView;
  /** Everything there is to see from now on. A slow viewer misses pictures, never the newest. */
  watch(signal: AbortSignal): AsyncIterable<BrowserPicture>;
  /** A PNG image. */
  screenshot(): Promise<Uint8Array>;
  /** Resolves once none of its processes is left. */
  close(): Promise<void>;
}

export interface BrowserProvider {
  /** Starts a browser with a clean profile. Its pages can use these sites and no others. */
  start(
    runId: string,
    sites: readonly string[],
    observer: BrowserObserver,
  ): Promise<BrowserSession>;
  /** Ends what an engine left behind that was killed. */
  cleanUp(): Promise<void>;
  /** Closes all browsers. */
  close(): Promise<void>;
}

export interface RunEnding {
  name: "branch" | "pull-request" | "merge" | "deploy";
  finish(run: Run, workspace: Workspace): Promise<StepResult>;
}
