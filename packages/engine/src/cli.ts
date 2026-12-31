#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { type EngineConnection, type Event, type Run, RunMode } from "@openagent/protocol";
import { createRun, fetchRun, fetchRuns, fetchStatus, followEvents } from "./client.ts";
import { engineHome, readConnection } from "./connection.ts";
import { startEngine } from "./engine.ts";
import { engineVersion } from "./version.ts";

const usage = `Usage: openagent <command>

  engine                      Start the engine and keep it running until Ctrl+C
  status                      Show the version of the running engine
  create <project> <request>  Create a run. --mode feature, change or bug
  runs                        List all runs, newest first
  show <run>                  Show one run as JSON
  events                      Follow events until Ctrl+C. --run <run>, --after <number>
  version                     Show the version of this tool`;

class UsageError extends Error {}

async function engine(): Promise<void> {
  // Listen before starting, so that a stop during start-up still cleans up.
  const stopped = new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  const running = await startEngine(engineHome());
  console.log(`Engine ${engineVersion} listening on ${running.connection.url}`);
  await stopped;
  await running.stop();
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

async function show(args: string[]): Promise<void> {
  const [id, ...rest] = parse({ args, allowPositionals: true }).positionals;
  if (!id || rest.length > 0) throw new UsageError("Give the id of one run");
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
      return engine();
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
    case "show":
      return show(args);
    case "events":
      return events(args);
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
