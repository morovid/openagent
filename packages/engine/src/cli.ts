#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  BrowserAction,
  type EngineConnection,
  type Event,
  type Run,
  RunMode,
} from "@openagent/protocol";
import { z } from "zod";
import {
  answerRun,
  closeBrowser,
  createRun,
  decideSite,
  fetchRun,
  fetchRuns,
  fetchStatus,
  followEvents,
  openBrowser,
  sendAction,
  startRun,
  stopRun,
} from "./client.ts";
import { engineHome, readConnection } from "./connection.ts";
import { engineVersion } from "./version.ts";

const usage = `Usage: openagent <command>

  engine                      Start the engine and keep it running until Ctrl+C.
                              --scenario <file> scripts the stand-in steps
                              --until-input-ends stops it when its standard input closes,
                              so that it never outlives the program that started it
  status                      Show the version of the running engine
  create <project> <request>  Create a run. --mode feature, change or bug
  runs                        List all runs, newest first
  start <run>                 Start working on a run
  answer <run> [option]       Answer the run's open question. --text <words>
  site <run> <site>           Allow a site that an agent asked for, until the run ends.
                              --deny refuses it
  stop <run>                  Stop a run for good
  show <run>                  Show one run as JSON
  browser <run> <address>     Open a page in the run's test browser, which has no window. The Mac
                              app shows it. --script <file> then does what the file lists
  browser <run> --close       Close the run's test browser
  events                      Follow events until Ctrl+C. --run <run>, --after <number>
  agent <folder> <task>       Give one agent a task and show its verdict. It can only read.
                              --model <provider/model>, --write allows changes
  version                     Show the version of this tool`;

class UsageError extends Error {}

async function engine(args: string[]): Promise<void> {
  // Loaded here only, because the flow's libraries would slow down every other command.
  const [{ startEngine }, { readScenario, stubSteps }] = await Promise.all([
    import("./engine.ts"),
    import("./stubs.ts"),
  ]);
  const { scenario, "until-input-ends": untilInputEnds } = parse({
    args,
    options: {
      scenario: { type: "string" },
      "until-input-ends": { type: "boolean", default: false },
    },
  }).values;
  const parts = scenario === undefined ? {} : { steps: stubSteps(await readScenario(scenario)) };
  // Listen before starting, so that a stop during start-up still cleans up.
  const stopped = new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
    if (untilInputEnds) process.stdin.once("close", resolve).resume();
  });
  try {
    const running = await startEngine(engineHome(), parts);
    console.log(`Engine ${engineVersion} listening on ${running.connection.url}`);
    await stopped;
    await running.stop();
  } finally {
    // An open input would keep the process alive.
    if (untilInputEnds) process.stdin.destroy();
  }
}

/** Tries out an agent alone, without a run or a running engine. */
async function agent(args: string[]): Promise<void> {
  const { values, positionals } = parse({
    args,
    allowPositionals: true,
    options: { model: { type: "string" }, write: { type: "boolean", default: false } },
  });
  const [folder, instructions, ...rest] = positionals;
  if (!folder || !instructions || rest.length > 0) {
    throw new UsageError("Give a folder and a task in quotes");
  }
  if (!values.model) throw new UsageError("Name a model with --model <provider/model>");
  const [{ OpenCodeRunner }, { loadProviders }, { readProjectConfig }] = await Promise.all([
    import("./opencode-runner.ts"),
    import("./providers.ts"),
    import("./project-config.ts"),
  ]);
  const home = engineHome();
  const settings = await readProjectConfig(resolve(folder));
  const abort = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => abort.abort(new Error("Cancelled")));
  }
  const runner = new OpenCodeRunner({
    configFolder: join(home, "opencode"),
    providers: await loadProviders(home),
  });
  try {
    const task = {
      step: "review",
      folder: resolve(folder),
      instructions,
      access: values.write ? "write" : "read",
      model: values.model,
      settings,
    } as const;
    const result = await runner.run(task, abort.signal, {
      report: (activity) => console.error(JSON.stringify(activity)),
      ...(process.stdin.isTTY ? { askForSite: askInTerminal } : {}),
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await runner.close();
  }
}

async function connect(): Promise<EngineConnection> {
  const connection = await readConnection(engineHome());
  if (!connection) throw new Error('No engine is running. Start one with "openagent engine"');
  try {
    await fetchStatus(connection);
  } catch (error) {
    throw new Error(`The engine did not answer: ${(error as Error).message}`);
  }
  return connection;
}

function parse<T extends NonNullable<Parameters<typeof parseArgs>[0]>>(config: T) {
  try {
    return parseArgs(config);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

const describeRun = (run: Run) =>
  `${run.id}  ${run.status}  ${run.mode ?? "mode undecided"}  ${run.request.split("\n")[0]}`;

function describeEvent({ seq, runId, at, body }: Event): string {
  const { type, ...details } = body;
  return `${seq}  ${at}  ${runId}  ${type}  ${JSON.stringify(details)}`;
}

async function create(args: string[]): Promise<void> {
  const { values, positionals } = parse({
    args,
    allowPositionals: true,
    options: { mode: { type: "string" } },
  });
  const [project, request, ...rest] = positionals;
  if (!project || !request || rest.length > 0) {
    throw new UsageError("Give a project folder and a request in quotes");
  }
  const mode = RunMode.optional().safeParse(values.mode);
  if (!mode.success) throw new UsageError("The mode must be feature, change or bug");
  const run = await createRun(await connect(), {
    project: resolve(project),
    request,
    mode: mode.data,
  });
  console.log(describeRun(run));
}

function runId(args: string[]): string {
  const [id, ...rest] = parse({ args, allowPositionals: true }).positionals;
  if (!id || rest.length > 0) throw new UsageError("Give the id of one run");
  return id;
}

async function answer(args: string[]): Promise<void> {
  const { values, positionals } = parse({
    args,
    allowPositionals: true,
    options: { text: { type: "string" } },
  });
  const [id, optionId, ...rest] = positionals;
  if (!id || rest.length > 0 || (!optionId && !values.text)) {
    throw new UsageError("Give the id of one run, and an option or --text");
  }
  const connection = await connect();
  const { question } = await fetchRun(connection, id);
  if (!question) throw new Error("This run has no open question");
  const { text } = values;
  console.log(
    describeRun(await answerRun(connection, id, { questionId: question.id, optionId, text })),
  );
}

async function site(args: string[]): Promise<void> {
  const { values, positionals } = parse({
    args,
    allowPositionals: true,
    options: { deny: { type: "boolean", default: false } },
  });
  const [id, name, ...rest] = positionals;
  if (!id || !name || rest.length > 0) throw new UsageError("Give the id of one run and a site");
  const connection = await connect();
  const { siteRequests } = await fetchRun(connection, id);
  const request = siteRequests.find(({ site, status }) => site === name && status === "open");
  if (!request) throw new Error(`No agent of this run waits for ${name}`);
  await decideSite(connection, id, request.id, { allow: !values.deny });
  console.log(`${name} is ${values.deny ? "refused" : "allowed"} until the run ends`);
}

async function browser(args: string[]): Promise<void> {
  const { values, positionals } = parse({
    args,
    allowPositionals: true,
    options: { close: { type: "boolean", default: false }, script: { type: "string" } },
  });
  const [id, url, ...rest] = positionals;
  if (!id || rest.length > 0 || values.close === (url !== undefined)) {
    throw new UsageError("Give the id of one run, and an address or --close");
  }
  // Read first, so that a mistake in it shows before anything happens.
  const script = values.script === undefined ? [] : await readScript(values.script);
  const connection = await connect();
  if (!url) {
    await closeBrowser(connection, id);
    return;
  }
  await openBrowser(connection, id, url);
  for (const action of script) {
    const { kind, ...details } = action;
    console.log([kind, ...Object.values(details)].join(" "));
    await sendAction(connection, id, action);
  }
}

async function readScript(file: string): Promise<BrowserAction[]> {
  const parsed = z.array(BrowserAction).safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error(`Invalid script:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** Asks in the terminal, on the error output, because the result goes to the normal one. */
async function askInTerminal(site: string, reason: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await terminal.question(
      `The agent wants to reach ${site}: ${reason}\nAllow? [y/N] `,
    );
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    terminal.close();
  }
}

async function show(args: string[]): Promise<void> {
  const id = runId(args);
  console.log(JSON.stringify(await fetchRun(await connect(), id), null, 2));
}

async function events(args: string[]): Promise<void> {
  const { values } = parse({
    args,
    options: { run: { type: "string" }, after: { type: "string", default: "0" } },
  });
  const after = Number(values.after);
  if (!Number.isSafeInteger(after) || after < 0) {
    throw new UsageError("--after must be a whole number");
  }
  const options = values.run === undefined ? { after } : { after, runId: values.run };
  for await (const event of followEvents(await connect(), options)) {
    console.log(describeEvent(event));
  }
}

async function main([command, ...args]: string[]): Promise<void> {
  switch (command) {
    case "engine":
      return engine(args);
    case "status": {
      const current = await fetchStatus(await connect());
      console.log(`Engine ${current.version} (process ${current.pid}, since ${current.startedAt})`);
      return;
    }
    case "create":
      return create(args);
    case "runs":
      for (const run of await fetchRuns(await connect())) console.log(describeRun(run));
      return;
    case "start": {
      const id = runId(args);
      console.log(describeRun(await startRun(await connect(), id)));
      return;
    }
    case "answer":
      return answer(args);
    case "site":
      return site(args);
    case "stop": {
      const id = runId(args);
      console.log(describeRun(await stopRun(await connect(), id)));
      return;
    }
    case "show":
      return show(args);
    case "browser":
      return browser(args);
    case "events":
      return events(args);
    case "agent":
      return agent(args);
    case "version":
      console.log(engineVersion);
      return;
    default:
      throw new UsageError(command ? `Unknown command: ${command}` : "Give a command");
  }
}

main(process.argv.slice(2)).catch((error: Error) => {
  const wrongUse = error instanceof UsageError;
  console.error(wrongUse ? `${error.message}\n\n${usage}` : error.message);
  process.exitCode = wrongUse ? 2 : 1;
});
