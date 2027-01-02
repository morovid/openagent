import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFile, mkdir, rm, rmdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { linkProgram } from "./link-program.ts";
import type { ProxyAccess } from "./network-proxy.ts";
import { commandContainer, type ProjectConfig, type Service } from "./project-config.ts";

/*
 * The containers of one agent: one for its commands, and one for each service of the project. They
 * have no network. See `network-proxy.ts` for how they reach each other and allowed sites.
 *
 * On a Mac this uses Apple's `container`, where each one is a virtual machine of its own. Elsewhere
 * it uses Docker, which understands the same arguments.
 */

const execute = promisify(execFile);
const tool = process.platform === "darwin" ? "container" : "docker";
const readyTimeoutMs = 120_000;

/** The names say which engine process they belong to, so that others can tell who still lives. */
const prefix = "openagent-agent";

export interface ShellCommand {
  command: string;
  env: Record<string, string | undefined>;
}

export interface AgentContainersOptions {
  folder: string;
  settings: ProjectConfig;
  access: ProxyAccess;
  /** For the sockets. Its path must be short, because socket paths are limited to 104 bytes. */
  scratch: string;
  /** Where the program for the containers is kept between launches. */
  linkFolder: string;
  signal: AbortSignal;
}

export class AgentContainers {
  readonly #options: AgentContainersOptions;
  readonly #id = `${prefix}-${process.pid}-${randomBytes(4).toString("hex")}`;
  readonly #names: string[] = [];
  #link = "";
  #mounts: string[] = [];
  #madeSettingsFolder = false;

  private constructor(options: AgentContainersOptions) {
    this.#options = options;
  }

  /** Resolves once all services are ready. On failure nothing is left running. */
  static async start(options: AgentContainersOptions): Promise<AgentContainers> {
    const containers = new AgentContainers(options);
    try {
      await containers.#start();
      return containers;
    } catch (error) {
      await containers.close();
      throw error;
    }
  }

  async #start(): Promise<void> {
    const { settings, linkFolder, signal } = this.#options;
    await removeAbandoned();
    this.#link = await linkProgram(tool, linkFolder);
    this.#mounts = await this.#projectMounts();
    signal.throwIfAborted();
    const commands = this.#startCommands(settings.commands.image);
    const services = (async () => {
      for (const [name, service] of Object.entries(settings.services)) {
        await this.#startService(name, service);
      }
    })();
    // Waits for both, so that nothing still starts while the rest is removed.
    for (const outcome of await Promise.allSettled([commands, services])) {
      if (outcome.status === "rejected") throw outcome.reason;
    }
  }

  #name(name: string): string {
    return `${this.#id}-${name}`;
  }

  /**
   * The working folder, at the same path as outside. Git's own files and the project's settings for
   * OpenAgent can only be read: the engine trusts both. They are mounts of their own, so a command
   * can't move them out of the way either.
   */
  async #projectMounts(): Promise<string[]> {
    const { folder } = this.#options;
    const settings = join(folder, ".openagent");
    this.#madeSettingsFolder = (await mkdir(settings, { recursive: true })) !== undefined;
    const git = join(folder, ".git");
    const details = await stat(git).catch(() => undefined);
    let source = git;
    if (details?.isFile()) {
      // In a Git worktree. Apple's tool loses the whole folder when a file directly in it is mounted
      // too, so it gets a copy from a folder that holds nothing else.
      source = join(this.#options.scratch, `${this.#id}-git`, "git");
      await mkdir(dirname(source));
      await copyFile(git, source);
    }
    return [
      ...["-v", `${folder}:${folder}`, "-v", `${settings}:${settings}:ro`],
      ...(details ? ["-v", `${source}:${git}:ro`] : []),
    ];
  }

  /** What every container gets. */
  async #create(name: string, args: string[]): Promise<void> {
    const { scratch, access, signal } = this.#options;
    const socket = join(scratch, `${this.#id.slice(-8)}-${this.#names.length}`);
    this.#names.push(name);
    await access.connect(name, socket);
    signal.throwIfAborted();
    // Not cut off by the signal. The container could then still appear after `close` looked for it.
    await execute(tool, [
      "run",
      "--detach",
      ...["--name", this.#name(name)],
      ...["--network", "none"],
      // To create the device that catches all traffic. There is no real network it could change.
      ...["--cap-add", "NET_ADMIN"],
      ...["-v", `${this.#link}:/openagent:ro`, "-v", `${socket}:/run/openagent.sock`],
      ...["--entrypoint", "/openagent/link"],
      ...args,
    ]).catch((error: unknown) => {
      throw explain(error);
    });
  }

  async #startCommands(image: string): Promise<void> {
    const { folder, access } = this.#options;
    await this.#pull(image);
    await this.#create(commandContainer, [
      "--init",
      ...["--user", "0", "-w", folder],
      ...this.#mounts,
      ...[image, "up", commandContainer],
    ]);
    await access.connected(commandContainer);
  }

  async #startService(name: string, service: Service): Promise<void> {
    const { folder, access, signal } = this.#options;
    const { image, environment, ports, ready, project } = service;
    await this.#pull(image);
    const command = service.command ?? (await this.#imageCommand(image));
    await this.#create(name, [
      ...Object.entries(environment).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
      ...(project ? ["-w", folder, ...this.#mounts] : []),
      // Waits for the connection, so that the service can use it from its first moment.
      ...[image, "wait", ...command],
    ]);
    const container = this.#name(name);
    await this.#run(["exec", "--detach", "--user", "0", container, "/openagent/link", "up", name]);

    const deadline = Date.now() + readyTimeoutMs;
    for (;;) {
      signal.throwIfAborted();
      try {
        for (const port of ports) (await access.reach(name, port)).destroy();
        await this.#run(["exec", container, ...(ready ?? ["/openagent/link", "connected"])]);
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (Date.now() < deadline && (await this.#isRunning(container))) {
          await delay(200, undefined, { signal });
          continue;
        }
        const { stdout, stderr } = await execute(tool, ["logs", container]).catch(() => ({
          stdout: "",
          stderr: (error as Error).message,
        }));
        const logs = `${stdout}${stderr}`.trim().slice(-2000);
        throw new Error(`The service ${name} did not get ready:\n${logs}`);
      }
    }
  }

  async #isRunning(container: string): Promise<boolean> {
    return (await listContainers()).includes(container);
  }

  async #pull(image: string): Promise<void> {
    const local = await this.#run(["image", "inspect", image]).catch(() => undefined);
    if (local === undefined) await this.#run(["image", "pull", image]);
  }

  /** The program the image itself starts, because ours takes its place. */
  async #imageCommand(image: string): Promise<string[]> {
    const command = findCommand(JSON.parse(await this.#run(["image", "inspect", image])));
    if (!command)
      throw new Error(`The image ${image} starts no program. Give the service a command`);
    return command;
  }

  async #run(args: string[]): Promise<string> {
    const { signal } = this.#options;
    try {
      return (await execute(tool, args, { signal, maxBuffer: 16 * 1024 * 1024 })).stdout;
    } catch (error) {
      signal.throwIfAborted();
      throw explain(error);
    }
  }

  /** Rewrites a command so that it runs in the agent's container. */
  wrap(invocation: ShellCommand, cwd: string): void {
    const variables: Record<string, string> = {
      // The folder belongs to the user of this computer, whom the container doesn't know.
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "safe.directory",
      GIT_CONFIG_VALUE_0: "*",
      // Git would update its index even for a mere look.
      GIT_OPTIONAL_LOCKS: "0",
    };
    const user: string[] = [];
    if (process.platform !== "darwin") {
      // Docker doesn't translate owners, so files would belong to root.
      user.push("--user", `${process.getuid?.()}:${process.getgid?.()}`);
      variables.HOME = "/tmp";
    }
    const inside =
      'if command -v bash >/dev/null; then exec bash -c "$0"; else exec sh -c "$0"; fi';
    // Ending the tool on this side doesn't end the command on the other side. See `end` below.
    const id = randomBytes(8).toString("hex");
    variables.OPENAGENT_COMMAND_ID = id;
    const container = this.#name(commandContainer);
    const args = [
      ...["exec", ...user, "--workdir", cwd],
      ...Object.entries(variables).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
      ...[container, "sh", "-c", inside],
    ];
    // As the same user, because others can't see which command a process belongs to.
    const end = [tool, "exec", ...user, container, "/openagent/link", "end", id];
    // Passed as variables, because shells differ in how they quote, and the user's may be any.
    invocation.env.OPENAGENT_COMMAND = invocation.command;
    invocation.env.OPENAGENT_START = [
      `trap ${quote(`${end.join(" ")} >/dev/null 2>&1`)} TERM INT`,
      `${[tool, ...args].map(quote).join(" ")} "$OPENAGENT_COMMAND" &`,
      "wait $!",
    ].join("\n");
    invocation.command = 'exec /bin/sh -c "$OPENAGENT_START"';
  }

  /** Ends everything that runs in them, and removes them. */
  async close(): Promise<void> {
    await remove(this.#names.map((name) => this.#name(name)));
    await rm(join(this.#options.scratch, `${this.#id}-git`), { recursive: true, force: true });
    if (this.#madeSettingsFolder) {
      // Only there to be mounted. Fails when something is in it by now.
      await rmdir(join(this.#options.folder, ".openagent")).catch(() => {});
    }
  }
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

async function listContainers(all = false): Promise<string[]> {
  const list = tool === "docker" ? ["ps", "--format", "{{.Names}}"] : ["ls", "--quiet"];
  const { stdout } = await execute(tool, [...list, ...(all ? ["--all"] : [])]);
  return stdout.split("\n").filter(Boolean);
}

async function remove(containers: string[]): Promise<void> {
  // One by one, because a name that doesn't exist would stop the others.
  await Promise.all(
    containers.map((container) => execute(tool, ["rm", "--force", container]).catch(() => {})),
  );
}

/** Removes what an engine left behind that was killed. Containers of a living one stay. */
async function removeAbandoned(): Promise<void> {
  const all = await listContainers(true).catch((error: unknown) => {
    throw explain(error);
  });
  await remove(
    all.filter((name) => {
      const pid = name.startsWith(`${prefix}-`) && Number(name.split("-")[2]);
      return pid && !isAlive(pid);
    }),
  );
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Docker and Apple's tool put the image's settings in different places. */
function findCommand(details: unknown): string[] | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const { Entrypoint, Cmd } = details as { Entrypoint?: unknown; Cmd?: unknown };
  const command = [Entrypoint, Cmd].flatMap((part) => (Array.isArray(part) ? part : []));
  if (command.length > 0) return command.map(String);
  for (const value of Object.values(details)) {
    const found = findCommand(value);
    if (found) return found;
  }
  return undefined;
}

function explain(error: unknown): Error {
  const { code, stderr, message } = error as Error & { code?: unknown; stderr?: string };
  if (code === "ENOENT") {
    return new Error(
      tool === "container"
        ? "Commands run in containers, but Apple's `container` tool is not installed. Get it from https://github.com/apple/container/releases"
        : "Commands run in containers, but Docker is not installed",
    );
  }
  const problem = stderr?.trim() || message;
  if (tool === "container" && /container system start|apiserver/.test(problem)) {
    return new Error(
      "Commands run in containers, but their service is off. Start it with: container system start",
    );
  }
  return new Error(problem);
}
