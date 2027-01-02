import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { SiteRequest } from "@openagent/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createRun, decideSite, fetchRun, startRun, stopRun } from "../src/client.ts";
import { type RunningEngine, startEngine } from "../src/engine.ts";
import { OpenCodeRunner } from "../src/opencode-runner.ts";
import { ProjectConfig } from "../src/project-config.ts";
import type { StepHandler } from "../src/steps.ts";
import { stubSteps } from "../src/stubs.ts";
import { hasContainers, image, linkFolder, ownContainers } from "./container-tool.ts";
import { type ModelServer, startModelServer } from "./model-server.ts";
import { eventsOf, scenario, settled } from "./play.ts";

let base: string;
let project: string;
let models: ModelServer;
let agents: OpenCodeRunner;
let running: RunningEngine | undefined;
let restart: () => Promise<RunningEngine>;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "openagent-flow-")));
  project = join(base, "project");
  await mkdir(project);
  models = await startModelServer();
  agents = new OpenCodeRunner({
    configFolder: join(base, "opencode"),
    providers: models.providers,
    loadModelList: false,
    linkFolder,
  });
});

afterEach(async () => {
  await running?.stop();
  running = undefined;
  await agents.close();
  await models.close();
  await rm(base, { recursive: true, force: true });
});

const settings = ProjectConfig.parse({ commands: { image } });
const small = scenario({ intake: [{ decisions: { mode: "change", small: true } }] });

async function startWithBuildAgent() {
  const build: StepHandler = ({ step, run, workspace, signal, report, sites, askForSite }) =>
    agents.run(
      {
        step,
        folder: workspace.folder,
        instructions: run.request,
        access: "write",
        model: "anthropic-like/small",
        settings,
        sites,
      },
      signal,
      { report, askForSite },
    );
  const steps = { ...stubSteps(small), build };
  restart = async () => {
    running = await startEngine(join(base, "home"), { steps });
    return running;
  };
  const engine = await restart();
  const run = await createRun(engine.connection, { project, request: "Say hello" });
  await startRun(engine.connection, run.id);
  return { engine, id: run.id };
}

test("an agent does a step of a run, and its work, verdict and tokens are saved", async () => {
  models.script(
    { tool: "write", input: { path: "hello.txt", content: "hello" } },
    { tool: "submit_verdict", input: { verdict: "pass", reason: "Said hello" } },
  );
  const { engine, id } = await startWithBuildAgent();
  await settled(engine, id);
  expect(await readFile(join(project, "hello.txt"), "utf8")).toBe("hello");
  const build = eventsOf(engine, id)
    .map(({ body }) => body)
    .filter((body) => "step" in body && body.step === "build");
  expect(build).toMatchObject([
    { type: "step.started" },
    { type: "step.activity", activity: { kind: "tool", tool: "write", target: "hello.txt" } },
    {
      type: "step.finished",
      result: {
        verdict: "pass",
        reason: "Said hello",
        usage: { reported: true, inputTokens: 200, outputTokens: 20 },
      },
    },
  ]);
});

test.runIf(hasContainers)("stopping a run waits until its agent has ended", async () => {
  const command = "touch started.txt; exec sleep 4712";
  models.script({ tool: "shell", input: { command } });
  const { engine, id } = await startWithBuildAgent();
  await vi.waitFor(() => readFile(join(project, "started.txt")), 20_000);
  expect(await stopRun(engine.connection, id)).toMatchObject({ status: "stopped" });
  expect(ownContainers()).toEqual([]);
});

test("the user decides about a site while the run works, and the answer lasts", async () => {
  const wish = { site: "one.example", reason: "To download a test file" };
  const ask = { tool: "request_site", input: wish };
  models.script(ask);
  const { engine, id } = await startWithBuildAgent();
  const request = await vi.waitFor(async () => {
    const [open] = (await fetchRun(engine.connection, id)).siteRequests;
    expect(open).toMatchObject({ ...wish, step: "build", status: "open" });
    return open as SiteRequest;
  }, 5000);

  // Nothing is lost when the engine restarts before the user answers.
  await engine.stop();
  models.script(ask, ask, { tool: "submit_verdict", input: { verdict: "pass" } });
  const restarted = await restart();
  const calls = models.requests.length;
  await vi.waitFor(() => expect(models.requests.length).toBeGreaterThan(calls), 5000);
  expect(restarted.store.getRun(id)?.siteRequests).toHaveLength(1);
  const decided = await decideSite(restarted.connection, id, request.id, { allow: true });
  expect(decided.siteRequests).toMatchObject([{ site: "one.example", status: "allowed" }]);
  await settled(restarted, id);
  const last = models.requests.at(-1)?.body;
  expect(last).toContain("The user allowed one.example");
  expect(last).toContain("one.example is already allowed");
  await expect(
    decideSite(restarted.connection, id, request.id, { allow: false }),
  ).rejects.toThrow();
});

test("the agent command answers with a provider from providers.json, without a key", async () => {
  const home = join(base, "home");
  await mkdir(home);
  const { settings, ...provider } = models.providers["openai-like"];
  const local = { ...provider, settings: { baseURL: settings?.baseURL } };
  await writeFile(join(home, "providers.json"), JSON.stringify({ local }));
  models.script({
    tool: "submit_verdict",
    input: { verdict: "pass", texts: [{ name: "Answer", text: "An empty folder" }] },
  });
  const cli = join(import.meta.dirname, "../dist/cli.js");
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [cli, "agent", project, "What is here?", "--model", "local/small"],
    { env: { ...process.env, OPENAGENT_HOME: home } },
  );
  expect(JSON.parse(stdout)).toMatchObject({
    verdict: "pass",
    outputs: [{ name: "Answer", text: "An empty folder" }],
    usage: { reported: true, inputTokens: 100 },
  });
});
