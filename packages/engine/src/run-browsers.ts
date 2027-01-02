import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  BrowserAction,
  BrowserInput,
  EventBody,
  Run,
  Event as SavedEvent,
} from "@openagent/protocol";
import type { BrowserPicture, BrowserProvider, BrowserSession } from "./contracts.ts";
import { readProjectConfig } from "./project-config.ts";
import type { RunStore } from "./store.ts";
import { BrowserProblem } from "./test-browser.ts";

export interface RunBrowsersOptions {
  home: string;
  store: RunStore;
  provider: BrowserProvider;
}

/** One test browser for each run that wants one, with what happens in it saved with the run. */
export class RunBrowsers {
  readonly #options: RunBrowsersOptions;
  readonly #open = new Map<string, Promise<BrowserSession>>();
  #ready: Promise<void> = Promise.resolve();

  constructor(options: RunBrowsersOptions) {
    this.#options = options;
  }

  /** Clears up after an engine that was killed. */
  recover(): void {
    const { store, provider } = this.#options;
    for (const run of store.listRuns()) {
      if (run.browser) this.#record(run.id, { type: "browser.closed", reason: "The engine ended" });
    }
    this.#ready = provider.cleanUp().catch((error: unknown) => {
      console.error("An earlier test browser could not be removed:", error);
    });
  }

  /** Opens a page for the user, who may go anywhere. Starts the browser if there is none. */
  async open(runId: string, url: string): Promise<void> {
    const session = await this.#start(runId, url);
    const { host, hostname, port } = new URL(url);
    session.allow(host);
    // Pages of a local app often use the other name of this computer for its parts.
    const other = { localhost: "127.0.0.1", "127.0.0.1": "localhost" }[hostname];
    if (other) session.allow(port ? `${other}:${port}` : other);
    await session.open(url);
  }

  async #start(runId: string, url: string): Promise<BrowserSession> {
    const existing = this.#open.get(runId);
    if (existing) return existing;
    const { store, provider } = this.#options;
    const starting = (async () => {
      const run = this.#activeRun(runId);
      await this.#ready;
      const { network } = await readProjectConfig(run.project);
      const allowed = run.siteRequests.filter(({ status }) => status === "allowed");
      const sites = [...network.allow, ...allowed.map(({ site }) => site)];
      const session = await provider.start(runId, sites, {
        record: (entry) => this.#record(runId, entry),
        ended: (reason) => {
          this.#open.delete(runId);
          this.#record(runId, { type: "browser.closed", reason });
        },
      });
      try {
        // The run may have ended in the meantime.
        this.#activeRun(runId);
        store.append(runId, { type: "browser.opened", url });
      } catch (error) {
        await session.close();
        throw error;
      }
      return session;
    })();
    this.#open.set(runId, starting);
    starting.catch(() => this.#open.delete(runId));
    return starting;
  }

  async act(runId: string, action: BrowserAction): Promise<void> {
    const session = await this.#session(runId);
    if (action.kind === "screenshot") await this.#saveScreenshot(runId, session);
    else await session.act(action);
  }

  async input(runId: string, inputs: BrowserInput[]): Promise<void> {
    await (await this.#session(runId)).input(inputs);
  }

  async takeOver(runId: string, takenOver: boolean): Promise<void> {
    (await this.#session(runId)).takeOver(takenOver);
  }

  async watch(runId: string, signal: AbortSignal): Promise<AsyncIterable<BrowserPicture>> {
    return (await this.#session(runId)).watch(signal);
  }

  screenshotFile(runId: string, name: string): string {
    return join(this.#options.home, "runs", runId, "screenshots", name);
  }

  async #saveScreenshot(runId: string, session: BrowserSession): Promise<void> {
    const { url } = session.view();
    const image = await session.screenshot();
    const name = `${new Date().toISOString().replaceAll(/[:.]/g, "-")}.png`;
    const file = this.screenshotFile(runId, name);
    await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
    await writeFile(file, image, { mode: 0o600 });
    this.#record(runId, { type: "browser.screenshot", name, url });
  }

  async close(runId: string): Promise<void> {
    const session = await this.#open.get(runId)?.catch(() => undefined);
    if (!session) return;
    this.#open.delete(runId);
    await session.close();
    this.#record(runId, { type: "browser.closed" });
  }

  async closeAll(): Promise<void> {
    // First, so that it also ends a download.
    const closed = this.#options.provider.close();
    await Promise.all([...this.#open.keys()].map((runId) => this.close(runId)));
    await closed;
    await this.#ready;
  }

  #activeRun(runId: string): Run {
    const run = this.#options.store.getRun(runId);
    if (!run || run.status === "finished" || run.status === "stopped") {
      throw new BrowserProblem("The run has ended");
    }
    return run;
  }

  #session(runId: string): Promise<BrowserSession> {
    const session = this.#open.get(runId);
    if (!session) throw new BrowserProblem("The run has no open browser");
    return session;
  }

  /** Nothing is added to a run that has ended. */
  #record(runId: string, body: EventBody): SavedEvent | undefined {
    const { store } = this.#options;
    const run = store.getRun(runId);
    if (!run || run.status === "finished" || run.status === "stopped") return undefined;
    return store.append(runId, body);
  }
}
