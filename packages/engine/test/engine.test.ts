import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { fetchStatus } from "../src/client.ts";
import { readConnection } from "../src/connection.ts";
import { type RunningEngine, startEngine } from "../src/engine.ts";
import { engineVersion } from "../src/version.ts";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

let home: string;
let engines: RunningEngine[];
let children: ChildProcess[];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "openagent-"));
  engines = [];
  children = [];
});

afterEach(async () => {
  for (const child of children) child.kill("SIGKILL");
  for (const engine of engines) await engine.stop();
  await rm(home, { recursive: true, force: true });
});

async function start(): Promise<RunningEngine> {
  const engine = await startEngine(home);
  engines.push(engine);
  return engine;
}

function spawnCli(...args: string[]) {
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, OPENAGENT_HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  return child;
}

async function runCli(...args: string[]) {
  const child = spawnCli(...args);
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const [code] = await once(child, "close");
  return { code, output };
}

test("answers a status request that carries the token", async () => {
  const { connection } = await start();
  expect(await fetchStatus(connection)).toMatchObject({
    version: engineVersion,
    pid: process.pid,
  });
});

test("refuses requests without the right token, even for unknown paths", async () => {
  const { connection } = await start();
  const attempts: [string, Record<string, string>][] = [
    ["/status", {}],
    ["/status", { authorization: "Bearer wrong" }],
    ["/status", { authorization: connection.token }],
    ["/missing", {}],
  ];
  for (const [path, headers] of attempts) {
    const response = await fetch(new URL(path, connection.url), { headers });
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(engineVersion);
  }
});

test("listens on localhost only and uses a new token at each launch", async () => {
  const first = await start();
  expect(new URL(first.connection.url).hostname).toBe("127.0.0.1");
  await first.stop();
  const second = await start();
  expect(second.connection.token).not.toBe(first.connection.token);
});

test("keeps the connection file private and removes it on stop", async () => {
  const engine = await start();
  expect((await stat(join(home, "engine.json"))).mode & 0o777).toBe(0o600);
  expect(await readConnection(home)).toEqual(engine.connection);
  await engine.stop();
  expect(await readdir(home)).toEqual(["flow.db", "runs.db"]);
});

test("allows only one engine, also when two start at once", async () => {
  const results = await Promise.allSettled([start(), start()]);
  expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  await expect(start()).rejects.toThrow("already running");
  const connection = await readConnection(home);
  expect(connection && (await fetchStatus(connection))).toBeTruthy();
});

test("starts over a broken connection file", async () => {
  await writeFile(join(home, "engine.json"), "{");
  const { connection } = await start();
  expect(await readConnection(home)).toEqual(connection);
});

test("command-line tool starts the engine, reports status and recovers after a kill", async () => {
  expect(await runCli("status")).toMatchObject({
    code: 1,
    output: expect.stringContaining("No engine is running"),
  });

  const killed = spawnCli("engine");
  await once(killed.stdout, "data");
  expect(await runCli("status")).toMatchObject({
    code: 0,
    output: expect.stringContaining(`Engine ${engineVersion}`),
  });
  killed.kill("SIGKILL");
  await once(killed, "close");
  expect(await runCli("status")).toMatchObject({
    code: 1,
    output: expect.stringContaining("did not answer"),
  });

  const next = spawnCli("engine");
  await once(next.stdout, "data");
  next.kill("SIGTERM");
  const [code] = await once(next, "close");
  expect(code).toBe(0);
  expect(await readdir(home)).toEqual(["flow.db", "runs.db"]);
});

function spawnWithInput() {
  const child = spawn(process.execPath, [cli, "engine", "--until-input-ends"], {
    env: { ...process.env, OPENAGENT_HOME: home },
    stdio: ["pipe", "pipe", "ignore"],
  });
  children.push(child);
  return child;
}

test("the engine stops when the program that started it is gone", async () => {
  const child = spawnWithInput();
  await once(child.stdout, "data");
  expect(await readConnection(home)).toBeDefined();
  child.stdin.end();
  expect(await once(child, "close")).toEqual([0, null]);
  expect(await readConnection(home)).toBeUndefined();
});

test("an open input doesn't keep a stopped or failed engine alive", async () => {
  const stopped = spawnWithInput();
  await once(stopped.stdout, "data");
  const failed = spawnWithInput();
  expect(await once(failed, "close")).toEqual([1, null]);
  stopped.kill("SIGTERM");
  expect(await once(stopped, "close")).toEqual([0, null]);
});

test("command-line tool creates, lists, shows and follows runs", async () => {
  await start();
  const created = await runCli("create", "samples/notes", "Add search", "--mode", "feature");
  expect(created.code).toBe(0);
  const id = created.output.split(" ")[0] as string;
  expect((await runCli("runs")).output).toBe(created.output);
  expect(JSON.parse((await runCli("show", id)).output)).toMatchObject({
    id,
    project: join(process.cwd(), "samples/notes"),
    mode: "feature",
  });

  expect((await runCli("start", id)).output).toContain("running");
  await expect.poll(async () => (await runCli("runs")).output).toContain("waiting");
  expect((await runCli("answer", id, "nope")).output).toContain("has no option nope");
  expect((await runCli("answer", id, "--text", "Only titles")).output).toContain("running");
  expect((await runCli("stop", id)).output).toContain("stopped");

  const events = spawnCli("events", "--run", id);
  expect(String(await once(events.stdout, "data"))).toContain("run.created");
  expect(await runCli("create", "samples/notes", "Add search", "--mode", "x")).toMatchObject({
    code: 2,
    output: expect.stringContaining("feature, change or bug"),
  });
  // Starts the tool many times, which takes close to the usual five seconds on a Mac.
}, 20_000);

test("command-line tool shows its usage for an unknown command", async () => {
  expect(await runCli("nope")).toMatchObject({
    code: 2,
    output: expect.stringContaining("Usage:"),
  });
});
