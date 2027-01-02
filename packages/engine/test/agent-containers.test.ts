import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AgentContainers, type ShellCommand } from "../src/agent-containers.ts";
import { NetworkProxy, type ProxyAccess } from "../src/network-proxy.ts";
import { ProjectConfig } from "../src/project-config.ts";
import {
  allContainers,
  hasContainers,
  image,
  linkFolder,
  ownContainers,
  tool,
} from "./container-tool.ts";

interface Agent {
  containers: AgentContainers;
  access: ProxyAccess;
  refused: string[];
  folder: string;
  run(command: string): Promise<{ code: number; stdout: string; stderr: string }>;
}

describe.runIf(hasContainers)("an agent's containers", { timeout: 60_000 }, () => {
  let base: string;
  let site: Server;
  let port: number;
  let proxy: NetworkProxy;
  let agents: Agent[];

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "oa-")));
    site = createServer((request, response) => response.end(`site ${request.headers.host}`));
    site.listen(0);
    await once(site, "listening");
    port = (site.address() as AddressInfo).port;
    // All names lead to the site on this computer.
    proxy = await NetworkProxy.start({
      resolve: async () => "127.0.0.1",
      allowLocalAddresses: true,
    });
    agents = [];
  });

  afterEach(async () => {
    await Promise.all(agents.map(({ containers }) => containers.close()));
    await proxy.close();
    site.close();
    await rm(base, { recursive: true, force: true });
    expect(ownContainers()).toEqual([]);
  });

  async function start(
    name: string,
    settings: object = {},
    files: Record<string, string> = {},
  ): Promise<Agent> {
    const folder = join(base, `${name}'s project`);
    await mkdir(folder);
    for (const [file, text] of Object.entries(files)) await writeFile(join(folder, file), text);
    const refused: string[] = [];
    const access = proxy.open([`good.example:${port}`], (refusedSite) => refused.push(refusedSite));
    const containers = await AgentContainers.start({
      folder,
      settings: ProjectConfig.parse({ commands: { image }, ...settings }),
      access,
      scratch: base,
      linkFolder,
      signal: new AbortController().signal,
    });
    const agent: Agent = {
      containers,
      access,
      refused,
      folder,
      run(command) {
        const invocation: ShellCommand = { command, env: { ...process.env } };
        containers.wrap(invocation, folder);
        const options = { env: invocation.env as NodeJS.ProcessEnv };
        return new Promise((resolve) => {
          const child = execFile(
            "/bin/sh",
            ["-c", invocation.command],
            options,
            (_, stdout, stderr) => resolve({ code: child.exitCode ?? -1, stdout, stderr }),
          );
        });
      },
    };
    agents.push(agent);
    return agent;
  }

  const get = (url: string) =>
    `node -e 'fetch("${url}").then(r=>r.text()).then(console.log,e=>console.log(e.cause?.code))'`;

  test("run commands in the working folder", async () => {
    const { run, folder } = await start("one");
    const result = await run(`echo "it's $0" | tee out.txt; echo bad >&2; uname -s; exit 7`);
    expect(result).toEqual({ code: 7, stdout: "it's sh\nLinux\n", stderr: "bad\n" });
    expect(await readFile(join(folder, "out.txt"), "utf8")).toBe("it's sh\n");
  });

  test("end a command that is cut off, with everything it started", async () => {
    const { run, folder, containers } = await start("one");
    await run("sleep 500 >/dev/null 2>&1 &");
    const invocation: ShellCommand = { command: "sleep 600 & touch on; sleep 700", env: {} };
    Object.assign(invocation.env, process.env);
    containers.wrap(invocation, folder);
    const env = invocation.env as NodeJS.ProcessEnv;
    // As OpenCode does it, for example when a command takes too long.
    const shell = spawn("/bin/sh", ["-c", invocation.command], { env, detached: true });
    await vi.waitFor(() => readFile(join(folder, "on")), 5000);
    process.kill(-(shell.pid as number), "SIGTERM");
    await once(shell, "exit");
    const left = (await run("ps -o args")).stdout;
    expect(left).not.toMatch(/^sleep [67]00/m);
    // What an earlier command left running on purpose, such as a server, goes on.
    expect(left).toMatch(/^sleep 500/m);
  });

  test("can't see or change anything else on this computer", async () => {
    await writeFile(join(base, "secret.txt"), "TOP-SECRET");
    const { run } = await start("one");
    expect((await run("cat ../secret.txt; ls /Users /home")).stdout).not.toMatch(/SECRET|malja/);
    await run("echo changed > ../secret.txt");
    expect(await readFile(join(base, "secret.txt"), "utf8")).toBe("TOP-SECRET");
  });

  test("reach allowed sites only, whatever a program tries, and say what was blocked", async () => {
    const { run, refused, access } = await start("one");
    expect((await run("ls /sys/class/net")).stdout).toBe("lo\nopenagent\n");
    expect((await run(get(`http://good.example:${port}/`))).stdout).toBe(
      `site good.example:${port}\n`,
    );
    expect(refused).toEqual([]);

    // A name, an address, a server of this computer, and a datagram. No proxy settings are used.
    await run(get("https://bad.example/"));
    await run(get("http://1.2.3.4:5678/"));
    const own = await run(get(`http://127.0.0.1:${port}/`));
    expect(own.stdout).toBe("ECONNREFUSED\n");
    const datagram = `const s=require("dgram").createSocket("udp4");s.send("x",99,"9.9.9.9",()=>s.close())`;
    await run(`node -e '${datagram}'; sleep 0.3`);
    expect(refused).toEqual(["bad.example", "1.2.3.4:5678", "9.9.9.9:99 (UDP)"]);

    // Nor is there a secret or a setting inside that could be used in another way.
    expect((await run("env; cat /etc/resolv.conf")).stdout).not.toMatch(/PROXY|agent:/i);

    access.allow(`bad.example:${port}`);
    expect((await run(get(`http://bad.example:${port}/`))).stdout).toContain("site bad.example");
  });

  // The API runs the project's own code and needs the database from its first moment.
  const api = `
    const net = require("node:net");
    const db = net.connect(7000, "db", () => {
      require("node:http").createServer((q, r) => {
        const c = net.connect({ port: 7000, host: "db", allowHalfOpen: true }, () => c.end(q.url));
        c.pipe(r);
      }).listen(8080);
    });
    db.on("error", (e) => { console.error("no database", e.code); process.exit(1); });`;
  const database = `require("node:net").createServer({ allowHalfOpen: true }, (c) => {
    c.on("error", () => {}); c.write(process.env.OWNER + " "); c.pipe(c);
  }).listen(7000, "127.0.0.1")`;
  const services = (owner: string) => ({
    db: { image, command: ["node", "-e", database], environment: { OWNER: owner }, ports: [7000] },
    api: { image, command: ["node", "api.cjs"], project: true, ports: [8080] },
  });

  test("belong to one agent, and its services reach each other", async () => {
    const both = ["one", "two"];
    const [one, two] = (await Promise.all(
      both.map((name) => start(name, { services: services(name) }, { "api.cjs": api })),
    )) as [Agent, Agent];
    expect(ownContainers()).toHaveLength(6);
    // The same names and ports lead every agent to its own.
    expect((await one.run(get("http://api:8080/hello"))).stdout).toBe("one /hello\n");
    expect((await two.run(get("http://api:8080/hello"))).stdout).toBe("two /hello\n");
    expect((await one.run(get("http://api:9999/"))).stdout).toBe("ECONNREFUSED\n");
    expect(one.refused).toEqual([]);

    // An agent can use the port of a service itself.
    const server = `require("http").createServer((q,r)=>r.end("mine")).listen(8080)`;
    const own = `node -e '${server}' & sleep 0.5; ${get("http://localhost:8080/")}; ${get("http://api:8080/")}`;
    expect((await one.run(`${own}; kill %1`)).stdout).toBe("mine\none /\n");

    await one.containers.close();
    expect((await two.run(get("http://api:8080/still"))).stdout).toBe("two /still\n");
  });

  test("large transfers arrive whole, many at once", async () => {
    const { run } = await start("one", { services: services("") }, { "api.cjs": api });
    const transfer = `
      const net = require("net"), { randomBytes } = require("crypto");
      const once = () => new Promise((done) => {
        const sent = randomBytes(2e6), got = [];
        const c = net.connect({ host: "db", port: 7000, allowHalfOpen: true }, () => c.end(sent));
        c.on("data", (d) => got.push(d));
        c.on("end", () => done(Buffer.concat(got).subarray(1).equals(sent)));
      });
      Promise.all(Array.from({ length: 40 }, once)).then((all) => console.log(all.every(Boolean)));`;
    await writeFile(join(agents[0]?.folder ?? "", "transfer.cjs"), transfer);
    expect((await run("node transfer.cjs")).stdout).toBe("true\n");
  });

  test("can't change Git's files or the project's settings, or move them away", async () => {
    const folder = join(base, "one's project");
    await mkdir(folder);
    execFileSync("git", ["init", "-q", folder]);
    await mkdir(join(folder, ".openagent"));
    await writeFile(join(folder, ".openagent/config.json"), "{}");
    await rm(join(base, "kept"), { recursive: true, force: true });
    const before = await readFile(join(folder, ".git/config"), "utf8");
    const containers = await AgentContainers.start({
      folder,
      settings: ProjectConfig.parse({ commands: { image } }),
      access: proxy.open([]),
      scratch: base,
      linkFolder,
      signal: new AbortController().signal,
    });
    const command = `echo x >> .git/config; echo x > .git/hooks/pre-commit; mv .git .git2; rm -rf .git;
      echo x > .openagent/config.json; mv .openagent .other; umount .git; echo ok > fine.txt`;
    const invocation: ShellCommand = { command, env: { ...process.env } };
    containers.wrap(invocation, folder);
    spawnSync("/bin/sh", ["-c", invocation.command], { env: invocation.env as NodeJS.ProcessEnv });
    await containers.close();
    expect((await readdir(folder)).sort()).toEqual([".git", ".openagent", "fine.txt"]);
    expect(await readFile(join(folder, ".git/config"), "utf8")).toBe(before);
    expect(await readdir(join(folder, ".git/hooks"))).not.toContain("pre-commit");
    expect(await readFile(join(folder, ".openagent/config.json"), "utf8")).toBe("{}");
  });

  test("work in a Git worktree, where .git is a file", async () => {
    const files = { ".git": "gitdir: /nowhere", "there.txt": "before" };
    const { run, folder } = await start("one", {}, files);
    const command = "cat there.txt; echo after > new.txt; echo x > .git; mv .git .git2; rm -f .git";
    expect((await run(command)).stdout).toBe("before");
    expect(await readFile(join(folder, "new.txt"), "utf8")).toBe("after\n");
    expect(await readFile(join(folder, ".git"), "utf8")).toBe("gitdir: /nowhere");
    expect((await readdir(folder)).sort()).toEqual([".git", ".openagent", "new.txt", "there.txt"]);
  });

  test("leave no empty settings folder behind", async () => {
    const { containers, folder } = await start("one");
    await containers.close();
    expect(await readdir(folder)).toEqual([]);
  });

  test("that fail to start say why, and nothing is left", async () => {
    const command = ["node", "-e", 'console.error("disk on fire"); process.exit(1)'];
    const failing = { db: { image, command, ports: [1] } };
    await expect(start("one", { services: failing })).rejects.toThrow(
      /service db did not get ready:\n.*disk on fire/s,
    );
  });

  test("of an engine that was killed are removed by the next one", async () => {
    // Alive until the container runs. Engines of other tests would remove it while it starts.
    const engine = spawn("sleep", ["600"]);
    const name = `openagent-agent-${engine.pid}-0000-agent`;
    execFileSync(tool, ["run", "-d", "--name", name, "--network", "none", image, "sleep", "600"]);
    engine.kill();
    await once(engine, "exit");
    await start("one");
    expect(allContainers()).not.toContain(name);
  });
});
