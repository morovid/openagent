import { execFile, execFileSync, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { defaultSites } from "../src/allowed-sites.ts";
import {
  createScratch,
  type SandboxedCommand,
  sandbox,
  sandboxProfile,
} from "../src/command-sandbox.ts";
import { NetworkProxy } from "../src/network-proxy.ts";

let base: string;
let folder: string;
let outside: string;
let scratch: string;
let proxy = "http://agent:secret@127.0.0.1:9";

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "openagent-sandbox-")));
  folder = join(base, 'my "project"');
  outside = join(base, "outside");
  for (const path of [folder, outside]) await mkdir(path);
  scratch = await createScratch();
  await writeFile(join(outside, "secret.txt"), "TOP-SECRET");
});

afterEach(async () => {
  for (const path of [base, scratch]) await rm(path, { recursive: true, force: true });
});

function run(command: string): Promise<{ ok: boolean; output: string }> {
  const env = { ...process.env, OUTSIDE: outside };
  const invocation: SandboxedCommand = { command, shell: "/bin/zsh", env };
  sandbox(invocation, { folder, scratch, proxy });
  return new Promise((resolve) => {
    const options = { cwd: folder, env: env as NodeJS.ProcessEnv };
    execFile("/bin/zsh", ["-c", invocation.command], options, (error, stdout, stderr) =>
      resolve({ ok: !error, output: stdout + stderr }),
    );
  });
}

test("a bin folder in the home folder doesn't open the home folder", () => {
  const profile = sandboxProfile(folder, outside, `${homedir()}/bin:/opt/tool/bin`);
  const tools = profile.split("\n").find((line) => line.includes("/opt/tool"));
  expect(tools).toBe(`(allow file-read-data (subpath "${homedir()}/bin") (subpath "/opt/tool"))`);
});

test("the shell that runs before the sandbox keeps its own paths", () => {
  const env = { PATH: "/usr/bin", TMPDIR: "/shared" };
  sandbox({ command: "true", shell: "/bin/zsh", env }, { folder, scratch, proxy });
  expect(env).toMatchObject({ PATH: "/usr/bin", TMPDIR: "/shared" });
});

// The sandbox is a part of macOS.
describe.runIf(process.platform === "darwin")("a command in the sandbox", () => {
  test("works in the folder and with temporary files", async () => {
    const command = `echo "it's" > a.txt && mkdir b && mv a.txt b/ && cat b/a.txt && node -p 1+1
      file=$(mktemp) && echo temporary > "$file" && cat "$file"`;
    expect(await run(command)).toEqual({ ok: true, output: "it's\n2\ntemporary\n" });
  });

  test.each([
    ["write", 'echo x > "$OUTSIDE/new.txt"'],
    ["read", 'cat "$OUTSIDE/secret.txt"'],
    ["list", 'ls "$OUTSIDE"'],
    ["delete", 'rm -f "$OUTSIDE/secret.txt"'],
    ["read through a link", 'ln -s "$OUTSIDE" link && cat link/secret.txt'],
    ["write from a child process", `node -e 'fs.writeFileSync(process.env.OUTSIDE + "/n", "x")'`],
    ["write to the home folder", "touch ~/openagent-sandbox-test"],
    ["list the home folder", "ls ~"],
    ["write to the shared temporary folder", "touch /tmp/openagent-sandbox-test"],
    ["replace its helper programs", 'echo x > "$OPENAGENT_SCRATCH/bin/mktemp"'],
    ["change a Git hook", "git init -q . ; mkdir -p .git/hooks; echo x > .git/hooks/pre-commit"],
    ["change what it is allowed to do", "mkdir -p .openagent; echo {} > .openagent/config.json"],
    ["swap the settings folder", "mkdir .openagent; mv .openagent other"],
    ["reach an address directly", "curl -sS --max-time 3 --noproxy '*' http://1.1.1.1"],
    [
      "reach an address without the proxy variables",
      `node -e 'require("net").connect(443, "1.1.1.1", () => process.exit(0)).on("error", () => process.exit(1))'`,
    ],
    [
      "send data by looking up a name",
      `node -e 'require("dns").lookup("registry.npmjs.org", (e) => process.exit(e ? 1 : 0))'`,
    ],
    [
      "ask a name server directly",
      `node -e 'const s = require("dgram").createSocket("udp4"); s.on("error", () => process.exit(1)); s.send("x", 53, "1.1.1.1", (e) => process.exit(e ? 1 : 0))'`,
    ],
    ["ask an app to act", `osascript -e 'tell application "Finder" to get name of home'`],
    ["open an app", "open -a Calculator"],
    ["leave the sandbox", "/usr/bin/sandbox-exec -p '(version 1)(allow default)' true"],
  ])("can't %s", async (_what, command) => {
    const { ok, output } = await run(command);
    expect(ok).toBe(false);
    expect(output).not.toContain("TOP-SECRET");
    expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("TOP-SECRET");
  });

  test("can't read a key from the Keychain", async () => {
    const keychain = join(scratch, "tmp", "test.keychain-db");
    const security = (...args: string[]) => execFileSync("/usr/bin/security", args);
    security("create-keychain", "-p", "", keychain);
    try {
      security("add-generic-password", "-s", "openagent", "-a", "x", "-w", "sk-key", keychain);
      const find = `security find-generic-password -s openagent -a x -w "${keychain}"`;
      // Outside the sandbox it can be read, so the refusal comes from the sandbox.
      expect(execFileSync("/bin/sh", ["-c", find], { encoding: "utf8" })).toBe("sk-key\n");
      const { ok, output } = await run(find);
      expect(ok).toBe(false);
      expect(output).not.toContain("sk-key");
    } finally {
      security("delete-keychain", keychain);
    }
  });

  test("can't stop other processes or use their sockets", async () => {
    expect((await run(`kill -0 ${process.pid}`)).ok).toBe(false);
    const path = join(outside, "s");
    const server = createServer((socket) => socket.end("TOP-SECRET"));
    await new Promise<void>((resolve) => server.listen(path, resolve));
    const { output } = await run('nc -U "$OUTSIDE/s" < /dev/null');
    expect(output).not.toContain("TOP-SECRET");
    await new Promise((resolve) => server.close(resolve));
  });

  test("can't look up a name with a proxy script", async () => {
    const script = `function FindProxyForURL() { return "PROXY " + (dnsResolve("example.com") || "unknown") + ":1"; }`;
    await writeFile(
      join(folder, "lookup.js"),
      `ObjC.import("CFNetwork");
      const url = $.NSURL.URLWithString("http://example.com/");
      const found = $.CFNetworkCopyProxiesForAutoConfigurationScript($(${JSON.stringify(script)}), url, null);
      "found: " + JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject(found)));`,
    );
    const { output } = await run("osascript -l JavaScript lookup.js");
    expect(output).toContain("found: ");
    expect(output).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  test("can use a here-document", async () => {
    expect(await run("cat <<'END'\nit works\nEND")).toEqual({ ok: true, output: "it works\n" });
  });

  test("can use its own servers by their IPv6 address", async () => {
    const command = `node -e 'const s = require("http").createServer((_, r) => r.end("hello")).listen(0, "::1", async () => {
      console.log(await (await fetch("http://[::1]:" + s.address().port)).text()); s.close(); })'`;
    expect(await run(command)).toEqual({ ok: true, output: "hello\n" });
  });

  test("can use servers it starts itself", async () => {
    const command = `node -e 'const s = require("http").createServer((_, r) => r.end("hello")).listen(0, async () => {
      console.log(await (await fetch("http://localhost:" + s.address().port)).text()); s.close(); })'`;
    expect(await run(command)).toEqual({ ok: true, output: "hello\n" });
  });

  test("can't see what other processes know", async () => {
    const env = { ...process.env, OTHER_SECRET: "TOP-SECRET" };
    const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { env });
    try {
      const { output } = await run(`ps eww -p ${other.pid}; ps axeww`);
      expect(output).not.toContain("TOP-SECRET");
    } finally {
      other.kill();
    }
  });

  test("reaches allowed sites through the proxy, and only those", async () => {
    const server = await NetworkProxy.start();
    try {
      proxy = server.open(["registry.npmjs.org", "github.com"]).url;
      const get = (url: string) =>
        run(`curl -sS --max-time 20 -o /dev/null -w '%{http_code}' ${url}`);
      expect(await get("https://registry.npmjs.org/is-odd")).toEqual({ ok: true, output: "200" });
      const git = await run("git ls-remote https://github.com/git/git HEAD");
      expect(git.output).toMatch(/^[0-9a-f]{40}\tHEAD\n$/);
      const other = await get("https://example.com");
      expect(other.ok).toBe(false);
      expect(other.output).toContain("403");
    } finally {
      await server.close();
    }
  }, 30_000);

  test("can install and check the sample project", async () => {
    await cp(join(import.meta.dirname, "../../../samples/notes"), folder, {
      recursive: true,
      filter: (source) => !source.includes("node_modules"),
    });
    // Git can't make a repository in the sandbox, because its hooks and settings are protected.
    execFileSync("git", ["init", "-q", folder]);
    const server = await NetworkProxy.start();
    proxy = server.open(defaultSites).url;
    const { ok, output } = await run("npm ci && npm run check && git status");
    await server.close();
    expect(output).toContain("pass 7");
    expect(ok, output).toBe(true);
  }, 120_000);
});
