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
import type { AgentTask } from "../src/contracts.ts";
import { OpenCodeRunner } from "../src/opencode-runner.ts";
import { type ModelServer, type Reply, startModelServer } from "./model-server.ts";

const sample = join(import.meta.dirname, "../../../samples/notes");
const pass = { tool: "submit_verdict", input: { verdict: "pass" } };
const use = (tool: string, input: unknown): Reply => ({ tool, input });

let base: string;
let folder: string;
let models: ModelServer;
let runner: OpenCodeRunner;
let activity: AgentActivity[];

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
  });
  activity = [];
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await runner.close();
  await models.close();
  await rm(base, { recursive: true, force: true });
});

const ask = (task: Partial<AgentTask> = {}, signal = new AbortController().signal) =>
  runner.run(
    { step: "review", folder, instructions: "Which stores exist?", access: "read", ...task },
    signal,
    (item) => activity.push(item),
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

  test("a writing agent changes files and runs commands", async () => {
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
      "shell",
      "submit_verdict",
      "write",
    ]);
  });

  test("a step can allow fewer tools", async () => {
    models.script(pass);
    await ask({ access: "write", tools: ["read", "shell"] });
    expect(models.requests[0]?.tools).toEqual(["read", "shell", "submit_verdict"]);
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

  test.runIf(process.platform === "darwin")(
    "commands reach only the task's sites",
    async () => {
      const command = "curl -sS --max-time 5 https://one.example https://two.example; true";
      models.script(use("shell", { command }), pass);
      await ask({ access: "write", sites: ["two.example"] });
      // The second one is allowed, but doesn't exist.
      expect(activity).toContainEqual({ kind: "site-refused", site: "one.example" });
      expect(activity).not.toContainEqual({ kind: "site-refused", site: "two.example" });
    },
    15_000,
  );

  test.runIf(process.platform === "darwin")("commands can't leave the folder", async () => {
    const command =
      "cat ../outside/secret.txt > stolen.txt; touch ../outside/new.txt; echo ok > in.txt";
    models.script(use("shell", { command }), pass);
    expect(await ask({ access: "write" })).toMatchObject({ verdict: "pass" });
    expect(await readFile(join(folder, "in.txt"), "utf8")).toBe("ok\n");
    expect(await readFile(join(folder, "stolen.txt"), "utf8")).toBe("");
    expect(await readdir(join(base, "outside"))).toEqual(["secret.txt"]);
  });

  test("commands don't see provider keys", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-secret");
    models.script(use("shell", { command: "echo key=$ANTHROPIC_API_KEY. > key.txt" }), pass);
    await ask({ access: "write" });
    expect(await readFile(join(folder, "key.txt"), "utf8")).toBe("key=.\n");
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
  const wait = "setTimeout(() => {}, 4711000)";
  const waiting = () => {
    const all = execFileSync("ps", ["axww", "-o", "args="], { encoding: "utf8" }).split("\n");
    return all.filter((line) => line.trim().endsWith(`-e ${wait}`)).length;
  };
  // Leaves the command's process group, as a server started by an agent might.
  const detach = "node detach.cjs";
  beforeEach(() =>
    writeFile(
      join(folder, "detach.cjs"),
      `require("node:child_process")
        .spawn(process.execPath, ["-e", ${JSON.stringify(wait)}], { detached: true, stdio: "ignore" })
        .unref();`,
    ),
  );

  test("cancelling stops the agent and everything it started", async () => {
    const command = `${detach}; node -e '${wait}' & echo started > started.txt; wait`;
    models.script(use("shell", { command }), pass);
    const abort = new AbortController();
    const result = ask({ access: "write" }, abort.signal);
    await vi.waitFor(() => readFile(join(folder, "started.txt")), 5000);
    await vi.waitFor(() => expect(waiting()).toBe(2), 5000);
    abort.abort(new Error("The run was stopped"));
    await expect(result).rejects.toThrow("The run was stopped");
    expect(waiting()).toBe(0);
    expect(models.requests).toHaveLength(1);
  });

  test("cancelling works while the model is thinking", async () => {
    models.script("hang");
    const abort = new AbortController();
    const result = ask({}, abort.signal);
    await vi.waitFor(() => expect(models.requests).toHaveLength(1), 5000);
    abort.abort(new Error("The run was stopped"));
    await expect(result).rejects.toThrow("The run was stopped");
  });

  test("a finished agent leaves no process behind either", async () => {
    models.script(use("shell", { command: detach }), pass);
    expect(await ask({ access: "write" })).toMatchObject({ verdict: "pass" });
    expect(waiting()).toBe(0);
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
