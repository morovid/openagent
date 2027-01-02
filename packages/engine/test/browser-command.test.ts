import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test } from "vitest";

const sample = fileURLToPath(new URL("../../../samples/notes/src/main.ts", import.meta.url));
const command = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

let home: string;
const programs: ChildProcess[] = [];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "openagent-"));
});

afterEach(async () => {
  for (const program of programs.splice(0)) {
    if (program.exitCode !== null || program.signalCode !== null) continue;
    program.kill();
    await once(program, "exit");
  }
  expect(browsers()).toBe(0);
  await rm(home, { recursive: true, force: true });
});

const environment = () => ({ ...process.env, OPENAGENT_HOME: home, DATABASE_URL: "" });

/** Starts a program and waits for its first line, which names its address. */
async function start(...args: string[]): Promise<{ program: ChildProcess; url: string }> {
  const program = spawn(process.execPath, args, {
    env: { ...environment(), PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  programs.push(program);
  const [line] = await once(program.stdout.setEncoding("utf8"), "data");
  return { program, url: /http:\S+/.exec(line)?.[0] ?? "" };
}

async function openagent(...args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)(process.execPath, [command, ...args], {
    env: environment(),
  });
  return stdout;
}

function browsers(): number {
  const all = execFileSync("ps", ["axww", "-o", "args="], { maxBuffer: 1e8, encoding: "utf8" });
  return all.split("\n").filter((line) => line.includes(`--user-data-dir=${home}`)).length;
}

test("a script adds a note in the sample app", async () => {
  const [{ url }] = await Promise.all([start(sample), start(command, "engine")]);
  const [run = ""] = (await openagent("create", home, "Try it")).split(" ");
  const script = join(home, "add.json");
  await writeFile(
    script,
    JSON.stringify([
      { kind: "fill", target: 'role=textbox[name="New note"]', text: "Milk" },
      { kind: "click", target: 'role=button[name="Add"]' },
      { kind: "wait-for", target: 'role=button[name="Delete Milk"]' },
      { kind: "screenshot" },
    ]),
  );
  await openagent("browser", run, url, "--script", script);
  expect(await (await fetch(`${url}/api/notes`)).text()).toContain("Milk");
  expect(browsers()).toBeGreaterThan(0);
  await openagent("browser", run, "--close");
  expect(browsers()).toBe(0);
});

test("nothing of a browser stays after its engine was killed", async () => {
  const [{ url }, { program }] = await Promise.all([start(sample), start(command, "engine")]);
  const [run = ""] = (await openagent("create", home, "Try it")).split(" ");
  await openagent("browser", run, url);
  program.kill("SIGKILL");
  await expect.poll(browsers, { timeout: 10_000 }).toBe(0);

  await start(command, "engine");
  const profiles = join(home, "browser-profiles");
  await expect.poll(() => readdir(profiles)).toEqual([]);
  expect(JSON.parse(await openagent("show", run))).not.toHaveProperty("browser");
});
