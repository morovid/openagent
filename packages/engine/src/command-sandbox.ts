import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { proxyVariables } from "./network-proxy.ts";
import { projectConfigFile } from "./project-config.ts";

/*
 * For projects that need the Mac itself, such as an app built with Xcode. All others run their
 * commands in containers, see `agent-containers.ts`.
 *
 * Keeps the commands of an agent inside its folder, with the sandbox built into macOS. Everything
 * a command starts stays in the same sandbox.
 *
 * Apple marks `sandbox-exec` as deprecated but offers nothing else that can confine ordinary
 * command-line tools. Should it ever be missing, commands fail. They never run without it.
 */

export interface SandboxedCommand {
  command: string;
  shell: string;
  env: Record<string, string | undefined>;
}

const quote = (path: string) => `"${path.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
const subpaths = (paths: string[]) => paths.map((path) => `(subpath ${quote(path)})`).join(" ");

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Where the tools on the search path are installed, such as a Node version in the home folder. */
function toolFolders(searchPath: string, home: string): string[] {
  return searchPath.split(delimiter).flatMap((entry) => {
    if (!entry.startsWith("/")) return [];
    const folder = real(entry);
    const parent = dirname(folder);
    const shared = [home, join(home, ".local"), "/", dirname(home)];
    // A tool's libraries are beside its `bin`, but `~/bin` must not open the whole home folder.
    return basename(folder) === "bin" && !shared.includes(parent) ? [parent] : [folder];
  });
}

/*
 * The `mktemp` of macOS ignores TMPDIR and uses the shared temporary folder, unless it gets a folder
 * with -p. A template with its own path must stay as it is.
 */
const mktemp = `#!/bin/sh
for argument; do
  case "$argument" in
    -t* | -[dqu]*t) break ;;
    -*[!dqu]* | [!-]*) exec /usr/bin/mktemp "$@" ;;
  esac
done
exec /usr/bin/mktemp -p "$TMPDIR" "$@"
`;

/** In this language, the last rule that matches wins. */
export function sandboxProfile(folder: string, scratch: string, searchPath: string): string {
  const home = real(homedir());
  const personal = ["/Users", "/Volumes", "/private/tmp", "/private/var/folders", home];
  const own = subpaths([folder, join(scratch, "tmp")]);
  return `(version 1)
(allow default)

; Files: read the system and the tools, change only the folder.
(deny file-write*)
(allow file-write* ${own})
(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/") (regex #"^/dev/ttys"))
(deny file-read-data ${subpaths(personal)})
(allow file-read-data ${subpaths(toolFolders(searchPath, home))})
(allow file-read-data (literal ${quote(join(home, ".gitconfig"))}) (subpath ${quote(join(home, ".config/git"))}))
(allow file-read-data ${own} (subpath ${quote(join(scratch, "bin"))}))
; Where Xcode's tools are. Without it, every \`git\` searches for them again, for about a second.
(allow file-read-data (literal ${quote(join(real(tmpdir()), "xcrun_db"))}))
; Git runs these later, outside the sandbox.
(deny file-write* (subpath ${quote(join(folder, ".git/hooks"))}) (literal ${quote(join(folder, ".git/config"))}))
; It says which sites are allowed. Renaming its folder would be a way around that.
(deny file-write* (literal ${quote(join(folder, projectConfigFile))}))
(deny file-write-unlink (literal ${quote(join(folder, dirname(projectConfigFile)))}))

; Ways to make a program outside the sandbox act: other processes, apps, jobs, local sockets.
; Without the window server, a command can't show the user a dialog either.
(deny signal)
(allow signal (target same-sandbox))
(deny process-info*)
(allow process-info* (target same-sandbox))
(deny appleevent-send)
(deny job-creation)
(deny mach-lookup
  (global-name "com.apple.coreservices.launchservicesd")
  (global-name-prefix "com.apple.lsd")
  (global-name-prefix "com.apple.windowserver")
  (global-name "com.apple.SecurityServer")
  (global-name "com.apple.securityd.xpc"))

; Network: this computer only, where the proxy and the project's own servers are. The proxy also
; looks up names, because a lookup alone can carry data out.
; These services would connect or look up names for a command, from outside the sandbox: through
; background downloads, proxy scripts, and addresses inside certificates.
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*") ${own})
(deny mach-lookup
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.cfnetwork.cfnetworkagent")
  (global-name "com.apple.trustd")
  (global-name "com.apple.trustd.agent")
  (global-name-prefix "com.apple.nsurlsessiond"))
`;
}

/**
 * Makes the folder that `sandbox` needs. Commands can write to its `tmp`, but not to its `bin`,
 * and the engine writes nothing there later, so it can't be led astray by a link.
 */
export async function createScratch(): Promise<string> {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "openagent-")));
  await mkdir(join(scratch, "tmp"));
  await mkdir(join(scratch, "bin"));
  await writeFile(join(scratch, "bin", "mktemp"), mktemp, { mode: 0o755 });
  return scratch;
}

/**
 * Rewrites a command so that it runs in the sandbox. All paths must be real paths.
 *
 * The outer shell reads the user's start-up files before the sandbox begins. So whatever points to
 * the scratch folder, where agents can write, is only set inside. Otherwise an agent could leave a
 * program there that those files run unconfined.
 */
export function sandbox(
  invocation: SandboxedCommand,
  { folder, scratch, proxy }: { folder: string; scratch: string; proxy: string },
): void {
  const { command, shell, env } = invocation;
  Object.assign(env, {
    // Passed as variables, because shells differ in how they quote.
    OPENAGENT_SANDBOX: sandboxProfile(folder, scratch, env.PATH ?? process.env.PATH ?? ""),
    OPENAGENT_SCRATCH: scratch,
    OPENAGENT_SHELL: shell,
    OPENAGENT_COMMAND: command,
    ...proxyVariables(proxy),
    // Git would try to save the proxy's login in the Keychain.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    // Otherwise pip asks trustd, which is blocked. It still checks certificates, with its own list.
    // A pip older than 24.2 doesn't know this value and says so.
    PIP_USE_DEPRECATED: "legacy-certs",
  });
  invocation.command = [
    'exec /usr/bin/sandbox-exec -p "$OPENAGENT_SANDBOX" /usr/bin/env',
    '"PATH=$OPENAGENT_SCRATCH/bin:$PATH"',
    '"TMPDIR=$OPENAGENT_SCRATCH/tmp"',
    // Where zsh keeps here-documents. It ignores TMPDIR.
    '"TMPPREFIX=$OPENAGENT_SCRATCH/tmp/zsh"',
    // npm would use the home folder, where it also keeps the user's access tokens.
    '"npm_config_cache=$OPENAGENT_SCRATCH/tmp/npm-cache"',
    '"npm_config_userconfig=$OPENAGENT_SCRATCH/tmp/npmrc"',
    '"$OPENAGENT_SHELL" -c "$OPENAGENT_COMMAND"',
  ].join(" ");
}
