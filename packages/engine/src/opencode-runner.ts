import { mkdir, readFile, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AgentActivity, StepResult, Usage } from "@openagent/protocol";
import { Plugin } from "@opencode/plugin";
import { OpenCode } from "@opencode/sdk";
import { z } from "zod";
import { AgentContainers } from "./agent-containers.ts";
import { defaultSites, isAllowed, Site } from "./allowed-sites.ts";
import { createScratch, sandbox } from "./command-sandbox.ts";
import type { AgentContact, AgentRunner, AgentTask, AgentTool } from "./contracts.ts";
import { assertInside, isInside } from "./folder-guard.ts";
import { endMarked } from "./leftover-processes.ts";
import { NetworkProxy, type ProxyAccess } from "./network-proxy.ts";
import { defaultSettings, type ProjectConfig } from "./project-config.ts";
import { keyVariables, type Providers } from "./providers.ts";
import { toStepResult, Verdict, verdictSchema } from "./verdict.ts";

const submitVerdict = "submit_verdict";
const requestSite = "request_site";

/** OpenCode's own names. `patch` replaces `edit` for some models. */
const toolNames: Record<AgentTool, string[]> = {
  read: ["read"],
  search: ["glob", "grep"],
  edit: ["edit", "write", "patch"],
  shell: ["shell"],
  web: ["websearch", "webfetch"],
};
const toolsFor: Record<AgentTask["access"], AgentTool[]> = {
  read: ["read", "search"],
  write: ["read", "search", "edit", "shell"],
};

export interface OpenCodeRunnerOptions {
  /** A folder of our own, so that the user's OpenCode settings and plugins don't apply. */
  configFolder: string;
  providers: Providers;
  /** `provider/model` */
  defaultModel?: string;
  /** Without the public list of models, only models named in `providers` can be used. */
  loadModelList?: boolean;
  /** Where the program for containers is kept. Beside the `configFolder` when missing. */
  linkFolder?: string;
}

type Host = Awaited<ReturnType<typeof OpenCode.create>>;
type Ending = { status: "done" | "interrupted" } | { status: "failed"; reason: string };

/** What the runner knows about one agent at work. */
interface Work {
  folder: string;
  tools: Set<string>;
  settings: ProjectConfig;
  sites: string[];
  access: ProxyAccess;
  /** Sites that were refused and that the agent hasn't been told about yet. */
  refused: Set<string>;
  askForSite: AgentContact["askForSite"];
  /** Started with the first command, because many agents never run one. */
  containers?: Promise<AgentContainers>;
  signal: AbortSignal;
  verdict?: Verdict;
  reminded: boolean;
  /** Why the work can't go on or its verdict can't be used. Ends the work. */
  rejected?: string;
  /** Whether each model call came with token counts. */
  counted: boolean[];
  toolCalls: Map<string, string>;
  report: (activity: AgentActivity) => void;
  ended: (ending: Ending) => void;
}

/** Runs agents with OpenCode, inside this process. */
export class OpenCodeRunner implements AgentRunner {
  readonly #options: OpenCodeRunnerOptions;
  readonly #work = new Map<string, Work>();
  readonly #running = new Set<Promise<unknown>>();
  readonly #closing = new AbortController();
  #host: Promise<Host> | undefined;
  /** For temporary files of commands. Sandboxed ones can't use the shared folder. */
  #scratch: string | undefined;
  #proxy: Promise<NetworkProxy> | undefined;

  constructor(options: OpenCodeRunnerOptions) {
    this.#options = options;
  }

  run(task: AgentTask, signal: AbortSignal, contact: AgentContact = {}): Promise<StepResult> {
    const running = this.#run(task, AbortSignal.any([signal, this.#closing.signal]), contact);
    this.#running.add(running);
    const forget = () => this.#running.delete(running);
    running.then(forget, forget);
    return running;
  }

  async close(): Promise<void> {
    this.#closing.abort(new Error("The agent runner is closing"));
    await Promise.allSettled(this.#running);
    await (await this.#host?.catch(() => undefined))?.close();
    await (await this.#proxy?.catch(() => undefined))?.close();
    if (this.#scratch) await rm(this.#scratch, { recursive: true, force: true });
  }

  async #run(
    task: AgentTask,
    signal: AbortSignal,
    { report = () => {}, askForSite }: AgentContact,
  ): Promise<StepResult> {
    signal.throwIfAborted();
    const model = parseModel(task.model ?? this.#options.defaultModel);
    if (!model) return failed("No model is set. Name one as provider/model");
    if (!this.#options.providers[model.providerID]) {
      return failed(`The provider ${model.providerID} is not set up. It needs a key`);
    }
    const folder = await realpath(task.folder);
    const settings = task.settings ?? defaultSettings;
    const prompt = await writePrompt(task, folder, settings);
    const host = await this.#start();
    this.#proxy ??= NetworkProxy.start();
    const proxy = await this.#proxy;
    signal.throwIfAborted();

    const tools = allowedTools(task);
    const { id: sessionID } = await host.sessions.create({
      // Without a title, OpenCode asks the model for one.
      title: task.step,
      location: { directory: folder },
      model,
      permissions: [
        { action: "*", resource: "*", effect: "deny" },
        ...[...tools].map((action) => ({ action, resource: "*", effect: "allow" }) as const),
      ],
    });
    const sites = [...defaultSites, ...settings.network.allow, ...(task.sites ?? [])];
    const refusedSites = new Set<string>();
    const access = proxy.open(sites, (site) => {
      work.refused.add(site);
      // Tools try again and again. Once is enough for the user.
      if (!refusedSites.has(site)) report({ kind: "site-refused", site });
      refusedSites.add(site);
    });
    const work: Work = {
      folder,
      tools,
      settings,
      sites,
      access,
      refused: new Set(),
      askForSite,
      signal,
      reminded: false,
      counted: [],
      toolCalls: new Map(),
      report,
      ended: () => {},
    };
    this.#work.set(sessionID, work);

    const interrupt = () => void host.sessions.interrupt({ sessionID }).catch(() => {});
    signal.addEventListener("abort", interrupt);
    const turn = async (text: string): Promise<Ending> => {
      const ending = new Promise<Ending>((resolve) => {
        work.ended = resolve;
      });
      await host.sessions.prompt({ sessionID, text });
      // An abort before the prompt had nothing to interrupt.
      if (signal.aborted) interrupt();
      return ending;
    };
    try {
      let ending = await turn(prompt);
      if (ending.status === "done" && !work.verdict && !work.reminded && !signal.aborted) {
        work.reminded = true;
        ending = await turn(
          `You stopped without a verdict. Call ${submitVerdict} now. Without it, your work counts as failed.`,
        );
      }
      signal.throwIfAborted();
      const { tokens } = await host.sessions.get({ sessionID });
      const usage: Usage =
        work.counted.length > 0 && work.counted.every(Boolean)
          ? {
              reported: true,
              inputTokens: tokens.input,
              outputTokens: tokens.output,
              reasoningTokens: tokens.reasoning,
              cacheReadTokens: tokens.cache.read,
              cacheWriteTokens: tokens.cache.write,
            }
          : { reported: false };
      if (work.verdict) return toStepResult(work.verdict, usage);
      if (ending.status === "failed") return failed(`The agent stopped: ${ending.reason}`, usage);
      return failed(work.rejected ?? "The agent gave no verdict, also after a reminder", usage);
    } finally {
      signal.removeEventListener("abort", interrupt);
      this.#work.delete(sessionID);
      await (await work.containers?.catch(() => undefined))?.close();
      access.revoke();
      // OpenCode sets this variable for every command it runs.
      await endMarked(`OPENCODE_SESSION_ID=${sessionID}`);
      await host.sessions.remove({ sessionID });
    }
  }

  #start(): Promise<Host> {
    this.#host ??= this.#createHost().catch((error: unknown) => {
      // The next task may try again.
      this.#host = undefined;
      throw error;
    });
    return this.#host;
  }

  async #createHost(): Promise<Host> {
    const { configFolder, providers, loadModelList = true } = this.#options;
    await mkdir(configFolder, { recursive: true, mode: 0o700 });
    this.#scratch ??= await createScratch();
    const scratch = this.#scratch;
    // OpenCode would run commands through this helper if it is installed, and leave it running.
    process.env.OPENCODE_PTY_BIN = join(configFolder, "not-installed");
    const host: Host = await OpenCode.create({
      config: {
        directory: configFolder,
        // A project's own OpenCode settings could add plugins, which run inside the engine.
        project: false,
        claude: false,
        content: JSON.stringify({
          providers,
          update: "disable",
          share: "disabled",
          snapshots: false,
        }),
      },
      models: { fetch: loadModelList },
      fs: { filewatcher: false },
      log: {
        level: "error",
        emit: ({ level, message }: { level: string; message: string }) =>
          console.error(`OpenCode ${level}: ${message}`),
      },
      plugins: [this.#plugin(() => host, scratch)],
    });
    const events = host.events.subscribe()[Symbol.asyncIterator]();
    // The first event says that the subscription is active.
    await events.next();
    void this.#follow(events);
    return host;
  }

  #plugin(host: () => Host, scratch: string) {
    return Plugin.define({
      id: "openagent",
      setup: async (context) => {
        await context.tool.transform((tools) =>
          tools.add({
            name: submitVerdict,
            description:
              "Ends your work with a verdict. Call it exactly once, alone, as your last action.",
            input: verdictSchema,
            options: { codemode: false },
            execute: async () => ({ content: "Verdict received. You are done." }),
          }),
        );
        await context.tool.transform((tools) =>
          tools.add({
            name: requestSite,
            description:
              "Asks the user to allow a site that commands can't reach, and waits for the answer. Use it only for a site the task really needs.",
            input: z.toJSONSchema(SiteWish, { target: "draft-7", io: "input" }),
            options: { codemode: false },
            execute: async (input, { sessionID }) => ({
              content: await this.#requestSite(sessionID, input),
            }),
          }),
        );
        await context.tool.hook("execute.after", async (call) => {
          const work = this.#work.get(call.sessionID);
          if (call.tool !== "shell" || !work || work.refused.size === 0) return;
          const note = describeRefused(work);
          work.refused.clear();
          if (call.status === "error") call.error.message += `\n\n${note}`;
          else call.result = withNote(call.result, note);
        });
        await context.tool.hook("execute.before", async ({ sessionID, tool, input }) => {
          const work = this.#work.get(sessionID);
          if (!work?.tools.has(tool)) throw new Error(`The tool ${tool} is not allowed here`);
          // Checked here, because OpenCode refuses a wrong format before it runs the tool.
          if (tool === submitVerdict) receiveVerdict(work, input);
          else if (tool === "webfetch") assertAllowed(work, input);
          else if (tool !== "shell" && tool !== requestSite)
            await assertInside(work.folder, tool, input);
        });
        // Runs before every model call.
        await context.session.hook("context", async ({ sessionID, tools }) => {
          const work = this.#work.get(sessionID);
          for (const tool of Object.keys(tools)) if (!work?.tools.has(tool)) delete tools[tool];
          if (work && !work.verdict && work.rejected === undefined) return;
          // The work is over, so another call would only cost tokens.
          void host()
            .sessions.interrupt({ sessionID })
            .catch(() => {});
          await new Promise(() => {});
        });
        await context.shell.hook("create.before", async (invocation) => {
          for (const variable of Object.values(keyVariables)) invocation.env[variable] = undefined;
          const cwd = await realpath(invocation.cwd);
          const work = [...this.#work.values()].find(({ folder }) => isInside(folder, cwd));
          if (!work) throw new Error(`${invocation.cwd} is outside the working folder`);
          if (work.settings.commands.macOS) {
            if (process.platform !== "darwin") {
              throw endWork(work, "The project runs its commands on macOS, but this is not a Mac");
            }
            sandbox(invocation, { folder: work.folder, scratch, proxy: work.access.url });
            return;
          }
          work.containers ??= AgentContainers.start({
            folder: work.folder,
            settings: work.settings,
            access: work.access,
            scratch,
            linkFolder:
              this.#options.linkFolder ?? join(dirname(this.#options.configFolder), "link"),
            signal: work.signal,
          });
          const containers = await work.containers.catch((error: Error) => {
            throw endWork(work, error.message);
          });
          containers.wrap(invocation, cwd);
        });
      },
    });
  }

  async #requestSite(sessionID: string, input: unknown): Promise<string> {
    const work = this.#work.get(sessionID);
    if (!work) throw new Error("The work has ended");
    const wish = SiteWish.safeParse(input);
    if (!wish.success) throw new Error(z.prettifyError(wish.error));
    const { site, reason } = wish.data;
    if (work.sites.includes(site)) return `${site} is already allowed.`;
    if (!work.askForSite) {
      return "No one can answer now. Find a way without the site, or end with a verdict that names it.";
    }
    if (!(await work.askForSite(site, reason))) {
      return `The user refused ${site}. Find a way without it, and don't ask for it again.`;
    }
    work.sites.push(site);
    work.access.allow(site);
    return `The user allowed ${site}. Run the command again.`;
  }

  async #follow(events: AsyncIterator<HostEvent>): Promise<void> {
    let reason = "OpenCode stopped";
    try {
      for (let next = await events.next(); !next.done; next = await events.next()) {
        this.#handle(next.value);
      }
    } catch (error) {
      reason = (error as Error).message;
    }
    for (const work of this.#work.values()) work.ended({ status: "failed", reason });
  }

  #handle({ type, data }: HostEvent): void {
    const work = "sessionID" in data ? this.#work.get(data.sessionID as string) : undefined;
    if (!work) return;
    const { report, toolCalls } = work;
    switch (type) {
      case "session.tool.input.started":
        toolCalls.set(data.id, data.name);
        break;
      case "session.tool.called": {
        const tool = toolCalls.get(data.id) ?? "unknown";
        if (tool === submitVerdict) break;
        const target = describeTarget(data.input);
        report({ kind: "tool", tool, ...(target ? { target } : {}) });
        break;
      }
      case "session.tool.failed": {
        const tool = toolCalls.get(data.id) ?? "unknown";
        report({ kind: "tool-failed", tool, reason: shorten(data.error.message) });
        break;
      }
      case "session.text.ended":
        if (data.text.trim()) report({ kind: "text", text: shorten(data.text.trim()) });
        break;
      case "session.retry.scheduled":
        report({ kind: "retry", reason: shorten(data.error.message) });
        break;
      case "session.step.ended": {
        // OpenCode turns missing counts into zeros, but no real call has an empty input.
        const { input, cache } = data.tokens;
        work.counted.push(input + cache.read + cache.write > 0);
        break;
      }
      case "session.execution.succeeded":
        work.ended({ status: "done" });
        break;
      case "session.execution.interrupted":
        work.ended({ status: "interrupted" });
        break;
      case "session.execution.failed":
        work.ended({ status: "failed", reason: data.error.message });
        break;
    }
  }
}

type HostEvent = Awaited<
  ReturnType<
    ReturnType<ReturnType<Host["events"]["subscribe"]>[typeof Symbol.asyncIterator]>["next"]
  >
>["value"];

const SiteWish = z.object({
  site: Site.describe("example.com, *.example.com or example.com:8443"),
  reason: z.string().trim().min(1).max(500).describe("Why the task needs it, for the user"),
});

/** Nothing the agent does could repair this, so its next call to the model doesn't happen. */
function endWork(work: Work, reason: string): Error {
  work.rejected ??= reason;
  return new Error(reason);
}

function describeRefused({ refused, askForSite }: Work): string {
  const advice = askForSite
    ? `If the task needs one of them, ask for it with ${requestSite}. UDP is never possible.`
    : "No one can allow them now.";
  return `OpenAgent blocked connections to: ${[...refused].join(", ")}. ${advice}`;
}

function withNote<Result extends { content?: unknown }>(result: Result, text: string): Result {
  const { content } = result;
  const parts = Array.isArray(content)
    ? content
    : content === undefined
      ? []
      : [{ type: "text", text: content }];
  return { ...result, content: [...parts, { type: "text", text }] };
}

/** This tool runs in the engine, so the proxy doesn't see it. */
function assertAllowed({ sites, report }: Work, input: unknown): void {
  const url = URL.parse(String((input as { url?: unknown } | undefined)?.url));
  const port = Number(url?.port || (url?.protocol === "http:" ? 80 : 443));
  if (url && isAllowed(sites, url.hostname, port)) return;
  report({ kind: "site-refused", site: url?.host || "unknown" });
  throw new Error(`The project doesn't allow ${url?.host || "this address"}`);
}

function receiveVerdict(work: Work, input: unknown): void {
  const parsed = Verdict.safeParse(input);
  if (parsed.success) {
    work.verdict = parsed.data;
    return;
  }
  const problem = z.prettifyError(parsed.error);
  if (work.reminded) work.rejected = `The agent's verdict was invalid twice:\n${problem}`;
  work.reminded = true;
  throw new Error(
    `The verdict is invalid. Correct it and call ${submitVerdict} again.\n${problem}`,
  );
}

function parseModel(name: string | undefined) {
  const [, providerID, id] = name?.match(/^([^/]+)\/(.+)$/) ?? [];
  return providerID && id ? { providerID, id } : undefined;
}

function allowedTools({ access, tools = toolsFor[access] }: AgentTask): Set<string> {
  const changing: AgentTool[] = ["edit", "shell"];
  const allowed = access === "read" ? tools.filter((tool) => !changing.includes(tool)) : tools;
  const needsSites = allowed.includes("shell") || allowed.includes("web");
  return new Set([
    ...allowed.flatMap((tool) => toolNames[tool]),
    submitVerdict,
    ...(needsSites ? [requestSite] : []),
  ]);
}

async function writePrompt(
  task: AgentTask,
  folder: string,
  settings: ProjectConfig,
): Promise<string> {
  const { instructions, access } = task;
  const rules = await projectRules(folder);
  return [
    instructions,
    rules &&
      `The project's own instructions for agents:\n\n<project-instructions>\n${rules}\n</project-instructions>`,
    access === "read" && "Don't change anything. You can only read.",
    allowedTools(task).has("shell") && describeCommands(settings),
    `Work only inside the current folder. No one can answer questions while you work, except about sites. When you are done, call ${submitVerdict} exactly once.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function describeCommands({ commands, services }: ProjectConfig): string {
  const reachable = Object.entries(services).map(
    ([name, { ports }]) =>
      `- ${[name, ...ports.map((port) => `${name}:${port}`)].slice(ports.length > 0 ? 1 : 0).join(", ")}`,
  );
  return [
    !commands.macOS && "Commands run in a Linux container of your own, as do the services below.",
    !commands.macOS && reachable.length > 0 && `Services, by host name:\n${reachable.join("\n")}`,
    "Commands reach only package registries and sites the project allows. After a command, you are told which other sites it tried.",
    "Git's own files can only be read, so don't commit. Your changes are saved for you.",
  ]
    .filter(Boolean)
    .join("\n");
}

async function projectRules(folder: string): Promise<string | undefined> {
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    try {
      await assertInside(folder, "read", { path: name });
      return await readFile(join(folder, name), "utf8");
    } catch {
      // Missing, or a link that leads out of the project.
    }
  }
  return undefined;
}

const shorten = (text: string) => (text.length > 2000 ? `${text.slice(0, 2000)}…` : text);

function describeTarget(input: Record<string, unknown>): string | undefined {
  const target = input.command ?? input.path ?? input.pattern ?? input.query ?? input.url;
  return typeof target === "string" ? shorten(target) : undefined;
}

const failed = (reason: string, usage: Usage = { reported: false }): StepResult => ({
  verdict: "fail",
  reason,
  outputs: [],
  usage,
});
