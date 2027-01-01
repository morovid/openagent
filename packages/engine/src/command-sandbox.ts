import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";

/*
 * Keeps the commands of an agent inside its folder, with the sandbox built into macOS. Everything
 * a command starts stays in the same sandbox.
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

/** In this language, the last rule that matches wins. */
export function sandboxProfile(folder: string, scratch: string, searchPath: string): string {
  const home = real(homedir());
  const personal = ["/Users", "/Volumes", "/private/tmp", "/private/var/folders", home];
  const own = subpaths([folder, scratch]);
  return `(version 1)
(allow default)

; Files: read the system and the tools, change only the folder.
(deny file-write*)
(allow file-write* ${own})
(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/") (regex #"^/dev/ttys"))
(deny file-read-data ${subpaths(personal)})
(allow file-read-data ${subpaths(toolFolders(searchPath, home))})
(allow file-read-data (literal ${quote(join(home, ".gitconfig"))}) (subpath ${quote(join(home, ".config/git"))}))
(allow file-read-data ${own})
; Git runs these later, outside the sandbox.
(deny file-write* (subpath ${quote(join(folder, ".git/hooks"))}) (literal ${quote(join(folder, ".git/config"))}))

; Ways to make a program outside the sandbox act: other processes, apps, jobs, local sockets.
(deny signal)
(allow signal (target same-sandbox))
(deny appleevent-send)
(deny job-creation)
(deny mach-lookup
  (global-name "com.apple.coreservices.launchservicesd")
  (global-name-prefix "com.apple.lsd")
  (global-name "com.apple.SecurityServer")
  (global-name "com.apple.securityd.xpc"))
(deny network-outbound (remote unix-socket))
(allow network-outbound (literal "/private/var/run/mDNSResponder") ${own})
`;
}

/** Rewrites a command so that it runs in the sandbox. All paths must be real paths. */
export function sandbox(invocation: SandboxedCommand, folder: string, scratch: string): void {
  const { command, shell, env } = invocation;
  Object.assign(env, {
    // Passed as variables, because shells differ in how they quote.
    OPENAGENT_SANDBOX: sandboxProfile(folder, scratch, env.PATH ?? process.env.PATH ?? ""),
    OPENAGENT_SHELL: shell,
    OPENAGENT_COMMAND: command,
    TMPDIR: scratch,
    // npm would use the home folder, where it also keeps the user's access tokens.
    npm_config_cache: join(scratch, "npm-cache"),
    npm_config_userconfig: join(scratch, "npmrc"),
  });
  invocation.command =
    'exec /usr/bin/sandbox-exec -p "$OPENAGENT_SANDBOX" "$OPENAGENT_SHELL" -c "$OPENAGENT_COMMAND"';
}
