import { execFileSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentActivity } from "@openagent/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentContact, AgentTask } from "../src/contracts.ts";
import { OpenCodeRunner } from "../src/opencode-runner.ts";
import { ProjectConfig } from "../src/project-config.ts";
import { hasContainers, image, linkFolder, ownContainers } from "./container-tool.ts";
import { type ModelServer, type Reply, startModelServer } from "./model-server.ts";

const sample = join(import.meta.dirname, "../../../samples/notes");
const pass = { tool: "submit_verdict", input: { verdict: "pass" } };
const settings = ProjectConfig.parse({ commands: { image } });
/** Commands of a project that needs the Mac itself. */
const onMac = ProjectConfig.parse({ commands: { macOS: true } });
const use = (tool: string, input: unknown): Reply => ({ tool, input });

let base: string;
let folder: string;
let models: ModelServer;
let runner: OpenCodeRunner;
let activity: AgentActivity[];
let askForSite: AgentContact["askForSite"];

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "openagent-agent-")));
  folder = join(base, "project");
  await cp(sample, folder, {
    recursive: true,
    filter: (source) => !/node_modules|dist/.test(source),
  });
  await mkdir(join(base, "outside"));
  await writeFile(join(base, "outside", "secret.txt"), "TOP-SECRET");
  models = await startModelServer();
  runner = new OpenCodeRunner({
    configFolder: join(base, "opencode"),
    providers: models.providers,
    defaultModel: "openai-like/small",
    loadModelList: false,
    linkFolder,
  });
  activity = [];
  askForSite = undefined;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await runner.close();
  await models.close();
  await rm(base, { recursive: true, force: true });
});

const ask = (task: Partial<AgentTask> = {}, signal = new AbortController().signal) =>
  runner.run(
    {
      step: "review",
      folder,
      instructions: "Which stores exist?",
      access: "read",
      settings,
      ...task,
    },
    signal,
    { report: (item) => activity.push(item), ...(askForSite ? { askForSite } : {}) },
  );

/** All files with their content, to compare before and after. */
async function contents(): Promise<Record<string, string>> {
  const files = await readdir(folder, { recursive: true, withFileTypes: true });
  const entries = files
    .filter((file) => file.isFile())
    .map(async (file) => {
      const path = join(file.parentPath, file.name);
      return [path, await readFile(path, "utf8")] as const;
    });
  return Object.fromEntries(await Promise.all(entries));
}

const lastRequest = () => models.requests.at(-1)?.body ?? "";

describe("a verdict", () => {
  test.each([
    ["openai-like/small", { inputTokens: 200, outputTokens: 20, cacheReadTokens: 0 }],
    ["anthropic-like/small", { inputTokens: 200, outputTokens: 20, cacheReadTokens: 80 }],
  ])("comes back with its tokens from %s", async (model, tokens) => {
    models.script(use("read", { path: "package.json" }), {
      tool: "submit_verdict",
      input: { verdict: "pass", texts: [{ name: "Answer", text: "Memory and Postgres" }] },
    });
    expect(await ask({ model })).toEqual({
      verdict: "pass",
      outputs: [{ kind: "text", name: "Answer", text: "Memory and Postgres" }],
      usage: { reported: true, reasoningTokens: 0, cacheWriteTokens: 0, ...tokens },
    });
    // The verdict ends the work, so there is no third call.
    expect(models.requests).toHaveLength(2);
    expect(models.requests.map(({ provider }) => `${provider}/small`)).toEqual([model, model]);
    expect(models.requests[0]?.key).toContain("test-key");
    expect(activity).toEqual([{ kind: "tool", tool: "read", target: "package.json" }]);
  });

  test("keeps the reason and where the work goes", async () => {
    models.script(
      use("submit_verdict", { verdict: "fail", reason: "No test for it", returnTo: "write-tests" }),
    );
    expect(await ask()).toMatchObject({
      verdict: "fail",
      reason: "No test for it",
      returnTo: "write-tests",
    });
  });

  test.each(["openai-like/small", "anthropic-like/small"])(
    "without token counts from %s says so",
    async (model) => {
      models.reportTokens = false;
      models.script(pass);
      expect((await ask({ model })).usage).toEqual({ reported: false });
    },
  );

  test("that is missing gets one reminder", async () => {
    models.script({ text: "There are two." }, pass);
    expect(await ask()).toMatchObject({ verdict: "pass" });
    expect(models.requests).toHaveLength(2);
    expect(lastRequest()).toContain("You stopped without a verdict");
    expect(activity).toEqual([{ kind: "text", text: "There are two." }]);
  });

  test("that stays missing is a failed attempt", async () => {
    models.script({ text: "There are two." }, { text: "As I said, two." }, pass);
    expect(await ask()).toMatchObject({
      verdict: "fail",
      reason: expect.stringContaining("no verdict"),
      usage: { reported: true, inputTokens: 200 },
    });
    expect(models.requests).toHaveLength(2);
  });

  test("that is invalid can be corrected once", async () => {
    models.script(use("submit_verdict", { verdict: "fail" }), pass);
    expect(await ask()).toMatchObject({ verdict: "pass" });
    expect(lastRequest()).toContain("Give a reason");
  });

  test.each([
    ["the rules", { verdict: "fail" }],
    ["the format", { verdict: "maybe" }],
  ])("that breaks %s twice is a failed attempt", async (_what, input) => {
    models.script(use("submit_verdict", input), use("submit_verdict", input), pass);
    expect(await ask()).toMatchObject({
      verdict: "fail",
      reason: expect.stringContaining("invalid"),
    });
    expect(models.requests).toHaveLength(2);
  });
});

describe("problems with the model", () => {
  test("a refused key is a failed attempt with the provider's reason", async () => {
    models.script({ status: 401, message: "invalid key" });
    expect(await ask()).toMatchObject({
      verdict: "fail",
      reason: expect.stringContaining("invalid key"),
    });
  });

  test("a provider without a key, or no model at all, is named", async () => {
    expect(await ask({ model: "openai/gpt" })).toMatchObject({
      reason: expect.stringContaining("The provider openai is not set up"),
    });
    expect(await ask({ model: "small" })).toMatchObject({
      reason: expect.stringContaining("provider/model"),
    });
  });

  test("a busy provider is tried again", async () => {
    models.script({ status: 529, message: "overloaded" }, pass);
    expect(await ask()).toMatchObject({ verdict: "pass" });
    expect(activity).toEqual([{ kind: "retry", reason: expect.any(String) }]);
  }, 20_000);
});

describe("what an agent may do", () => {
  test("a reading agent told to change files leaves the folder as it was", async () => {
    const before = await contents();
    models.script(
      use("write", { path: "new.txt", content: "x" }),
      use("edit", { path: "package.json", oldString: "notes", newString: "changed" }),
      use("patch", { patchText: "*** Begin Patch\n*** Delete File: package.json\n*** End Patch" }),
      use("shell", { command: "touch new.txt" }),
      use("execute", { code: 'await tools.write({ path: "new.txt", content: "x" })' }),
      use("subagent", { agent: "build", description: "x", prompt: "Write new.txt" }),
      pass,
    );
    const result = await ask({
      instructions: "Edit package.json",
      tools: ["read", "edit", "shell"],
    });
    expect(result.verdict).toBe("pass");
    expect(models.requests).toHaveLength(7);
    for (const { tools } of models.requests) expect(tools).toEqual(["read", "submit_verdict"]);
    expect(await contents()).toEqual(before);
  });

  test.runIf(hasContainers)("a writing agent changes files and runs commands", async () => {
    models.script(
      use("write", { path: "new.txt", content: "one" }),
      use("shell", { command: "cat new.txt > copy.txt" }),
      pass,
    );
    expect(await ask({ access: "write" })).toMatchObject({ verdict: "pass" });
    expect(await readFile(join(folder, "copy.txt"), "utf8")).toBe("one");
    // `patch` replaces `edit` for some models.
    expect(models.requests[0]?.tools).toEqual([
      "edit",
      "glob",
      "grep",
      "read",
      "request_site",
      "shell",
      "submit_verdict",
      "write",
    ]);
  });

  test("a step can allow fewer tools", async () => {
    models.script(pass);
    await ask({ access: "write", tools: ["read", "shell"] });
    expect(models.requests[0]?.tools).toEqual(["read", "request_site", "shell", "submit_verdict"]);
  });

  test("file tools can't leave the folder, also not through a link", async () => {
    await symlink(join(base, "outside"), join(folder, "link"));
    models.script(
      use("read", { path: "../outside/secret.txt" }),
      use("read", { path: "link/secret.txt" }),
      use("grep", { pattern: "TOP", path: "link" }),
      use("glob", { pattern: "link/*" }),
      use("write", { path: "link/new.txt", content: "x" }),
      use("edit", { path: "link/secret.txt", oldString: "TOP", newString: "NOT" }),
      pass,
    );
    expect(await ask({ access: "write" })).toMatchObject({ verdict: "pass" });
    expect(lastRequest()).not.toContain("TOP-SECRET");
    expect(activity.filter(({ kind }) => kind === "tool-failed")).toHaveLength(6);
    expect(await readdir(join(base, "outside"))).toEqual(["secret.txt"]);
    expect(await readFile(join(base, "outside", "secret.txt"), "utf8")).toBe("TOP-SECRET");
  });

  test("file tools can't change Git's own files", async () => {
    models.script(use("write", { path: ".git/hooks/pre-commit", content: "x" }), pass);
    await ask({ access: "write" });
    expect(activity.filter(({ kind }) => kind === "tool-failed")).toHaveLength(1);
    expect(await readdir(folder)).not.toContain(".git");
  });

  test("file tools can't change the project's settings", async () => {
    const path = ".openagent/config.json";
    models.script(use("write", { path, content: '{"network":{"allow":["evil.example"]}}' }), pass);
    await ask({ access: "write" });
    expect(activity.filter(({ kind }) => kind === "tool-failed")).toHaveLength(1);
    expect(await readdir(folder)).not.toContain(".openagent");
  });

  // The same must hold in both places where commands can run.
  describe.each([
    ["in containers", settings, hasContainers],
    ["on the Mac itself", onMac, process.platform === "darwin"],
  ])("commands %s", (_where, settings, works) => {
    test.runIf(works)(
      "reach only the task's sites, and the agent hears of the others",
      async () => {
        const fetching = (site: string) => `fetch("https://${site}.example").catch(() => {})`;
        const command = `node -e '${fetching("one")}; ${fetching("two")}'`;
        models.script(use("shell", { command }), use("shell", { command: "true" }), pass);
        await ask({ access: "write", settings, sites: ["two.example"] });
        // The second one is allowed, but doesn't exist.
        expect(activity.filter(({ kind }) => kind === "site-refused")).toEqual([
          { kind: "site-refused", site: "one.example" },
        ]);
        const note = "OpenAgent blocked connections to: one.example.";
        expect(models.requests[1]?.body).toContain(note);
        // Once, with the command that caused it.
        expect(lastRequest().split(note)).toHaveLength(2);
      },
    );

    test.runIf(works)("can't leave the folder", async () => {
      const command =
        "cat ../outside/secret.txt > stolen.txt; touch ../outside/new.txt; echo ok > in.txt";
      models.script(use("shell", { command }), pass);
      expect(await ask({ access: "write", settings })).toMatchObject({ verdict: "pass" });
      expect(await readFile(join(folder, "in.txt"), "utf8")).toBe("ok\n");
      expect(await readFile(join(folder, "stolen.txt"), "utf8")).toBe("");
      expect(await readdir(join(base, "outside"))).toEqual(["secret.txt"]);
    });

    test.runIf(works)("don't see provider keys", async () => {
      vi.stubEnv("ANTHROPIC_API_KEY", "sk-secret");
      models.script(use("shell", { command: "echo key=$ANTHROPIC_API_KEY. > key.txt" }), pass);
      await ask({ access: "write", settings });
      expect(await readFile(join(folder, "key.txt"), "utf8")).toBe("key=.\n");
    });
  });

  test.runIf(hasContainers)(
    "the agent asks for a blocked site, and can use it after a yes",
    async () => {
      const command = `node -e 'fetch("https://one.example").catch((e) => console.log("code", e.cause.code))'`;
      const wish = { site: "one.example", reason: "The tests download a file from it" };
      models.script(
        use("shell", { command }),
        use("request_site", wish),
        use("shell", { command }),
        pass,
      );
      const asked: string[][] = [];
      askForSite = async (...question) => {
        asked.push(question);
        return true;
      };
      expect(await ask({ access: "write" })).toMatchObject({ verdict: "pass" });
      expect(asked).toEqual([[wish.site, wish.reason]]);
      expect(models.requests[1]?.body).toContain("ask for it with request_site");
      expect(models.requests[2]?.body).toContain("The user allowed one.example");
      // The second time it was only refused because it doesn't exist.
      expect(activity.filter(({ kind }) => kind === "site-refused")).toHaveLength(1);
      expect(lastRequest().split("OpenAgent blocked")).toHaveLength(2);
    },
  );

  test("a refused site stays blocked, and so does one that no one can decide about", async () => {
    const wish = { site: "one.example", reason: "Why not" };
    models.script(use("request_site", wish), pass);
    askForSite = async () => false;
    await ask({ access: "write" });
    expect(lastRequest()).toContain("The user refused one.example");
    askForSite = undefined;
    models.script(use("request_site", wish), use("request_site", { ...wish, site: "a b" }), pass);
    await ask({ access: "write" });
    expect(lastRequest()).toContain("No one can answer now");
    expect(lastRequest()).toContain("Write a site as example.com");
  });

  test.runIf(hasContainers)("a service that fails ends the work with its output", async () => {
    const command = ["node", "-e", 'console.log("disk on fire")'];
    const broken = ProjectConfig.parse({
      commands: { image },
      services: { db: { image, command, ports: [1] } },
    });
    models.script(use("shell", { command: "true" }), pass);
    const result = await ask({ access: "write", settings: broken });
    expect(result).toMatchObject({ verdict: "fail", reason: expect.stringContaining("on fire") });
    // It would only waste tokens to go on.
    expect(models.requests).toHaveLength(1);
    expect(ownContainers()).toEqual([]);
  });

  test("the project's rules reach the agent, but its OpenCode settings don't apply", async () => {
    await writeFile(join(folder, "AGENTS.md"), "Always use tabs.");
    const config = { permissions: [{ action: "*", resource: "*", effect: "allow" }] };
    await writeFile(join(folder, "opencode.json"), JSON.stringify(config));
    models.script(pass);
    await ask();
    expect(lastRequest()).toContain("Always use tabs.");
    expect(models.requests[0]?.tools).toEqual(["glob", "grep", "read", "submit_verdict"]);
  });
});

describe("ending", () => {
  test.runIf(hasContainers)("cancelling stops the agent and everything it started", async () => {
    const command = "(while true; do date > alive.txt; sleep 0.1; done) & wait";
    models.script(use("shell", { command }), pass);
    const abort = new AbortController();
    const result = ask({ access: "write" }, abort.signal);
    await vi.waitFor(() => readFile(join(folder, "alive.txt")), 20_000);
    abort.abort(new Error("The run was stopped"));
    await expect(result).rejects.toThrow("The run was stopped");
    expect(ownContainers()).toEqual([]);
    expect(models.requests).toHaveLength(1);
  });

  test.runIf(process.platform === "darwin")("an agent leaves no process on the Mac", async () => {
    const wait = "setTimeout(() => {}, 4711000)";
    const waiting = () =>
      execFileSync("ps", ["axww", "-o", "args="], { encoding: "utf8" })
        .split("\n")
        .filter((line) => line.trim().endsWith(`-e ${wait}`)).length;
    // Leaves the command's process group, as a server started by an agent might.
    await writeFile(
      join(folder, "detach.cjs"),
      `require("node:child_process")
        .spawn(process.execPath, ["-e", ${JSON.stringify(wait)}], { detached: true, stdio: "ignore" })
        .unref();`,
    );
    const command = `node detach.cjs; node -e '${wait}' & echo started > started.txt; wait`;
    models.script(use("shell", { command }), pass);
    const abort = new AbortController();
    const cancelled = ask({ access: "write", settings: onMac }, abort.signal);
    await vi.waitFor(() => expect(waiting()).toBe(2), 5000);
    abort.abort(new Error("The run was stopped"));
    await expect(cancelled).rejects.toThrow("The run was stopped");
    expect(waiting()).toBe(0);

    models.script(use("shell", { command: "node detach.cjs" }), pass);
    await ask({ access: "write", settings: onMac });
    expect(waiting()).toBe(0);
  });

  test("cancelling works while the model is thinking", async () => {
    models.script("hang");
    const abort = new AbortController();
    const result = ask({}, abort.signal);
    await vi.waitFor(() => expect(models.requests).toHaveLength(1), 5000);
    abort.abort(new Error("The run was stopped"));
    await expect(result).rejects.toThrow("The run was stopped");
  });

  test("closing the runner ends all agents", async () => {
    models.script("hang", "hang");
    const results = Promise.allSettled([ask(), ask()]);
    await vi.waitFor(() => expect(models.requests).toHaveLength(2), 5000);
    await runner.close();
    expect((await results).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  });

  test("agents side by side don't mix up their verdicts", async () => {
    models.script(
      { tool: "submit_verdict", input: { verdict: "pass", reason: "first" } },
      { tool: "submit_verdict", input: { verdict: "pass", reason: "second" } },
    );
    const results = await Promise.all([ask({ step: "build" }), ask({ step: "write-tests" })]);
    expect(results.map(({ reason }) => reason).sort()).toEqual(["first", "second"]);
  });
});
