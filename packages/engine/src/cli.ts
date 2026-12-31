#!/usr/bin/env node
import { fetchStatus } from "./client.ts";
import { engineHome, readConnection } from "./connection.ts";
import { startEngine } from "./engine.ts";
import { engineVersion } from "./version.ts";

const usage = `Usage: openagent <command>

  engine    Start the engine and keep it running until Ctrl+C
  status    Show the version of the running engine
  version   Show the version of this tool`;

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

async function status(): Promise<void> {
  const connection = await readConnection(engineHome());
  if (!connection) throw new Error('No engine is running. Start one with "openagent engine"');
  let current: Awaited<ReturnType<typeof fetchStatus>>;
  try {
    current = await fetchStatus(connection);
  } catch (error) {
    throw new Error(`The engine did not answer: ${(error as Error).message}`);
  }
  console.log(`Engine ${current.version} (process ${current.pid}, since ${current.startedAt})`);
}

async function main(command: string | undefined): Promise<void> {
  switch (command) {
    case "engine":
      return engine();
    case "status":
      return status();
    case "version":
      console.log(engineVersion);
      return;
    default:
      console.error(usage);
      process.exitCode = 2;
  }
}

main(process.argv[2]).catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
