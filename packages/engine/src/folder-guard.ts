import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { projectConfigFile } from "./project-config.ts";

/** Where a path really leads once links are followed. The end of it may not exist yet. */
async function realLocation(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) throw error;
    return resolve(await realLocation(parent), relative(parent, path));
  }
}

/** The paths a file tool is about to touch. */
function pathsIn(folder: string, tool: string, input: unknown): string[] {
  const { path, pattern, patchText } = (input ?? {}) as Record<string, unknown>;
  const start = resolve(folder, typeof path === "string" ? path : ".");
  const paths = [start];
  if (tool === "glob" && typeof pattern === "string") {
    // The part before the first wildcard is a plain path.
    paths.push(resolve(start, pattern.split(/[*?[{(!]/, 1)[0] ?? ""));
  }
  if (tool === "patch" && typeof patchText === "string") {
    const headers = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;
    for (const [, file = "."] of patchText.matchAll(headers))
      paths.push(resolve(folder, file.trim()));
  }
  return paths;
}

/** Both must be real paths. */
export function isInside(folder: string, path: string): boolean {
  const inside = relative(folder, path);
  return inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

const changes = ["edit", "write", "patch"];

/**
 * Refuses file tools that would leave the folder, also through a link. OpenCode's own check only
 * looks at the written path. The folder must be a real path.
 */
export async function assertInside(folder: string, tool: string, input: unknown): Promise<void> {
  // Most Macs don't tell upper from lower case in file names.
  const config = join(folder, projectConfigFile).toLowerCase();
  for (const path of pathsIn(folder, tool, input)) {
    const location = await realLocation(path);
    if (!isInside(folder, location)) throw new Error(`${path} is outside the working folder`);
    // Git runs hooks later, outside the sandbox that agents' commands are in.
    if (changes.includes(tool) && isInside(join(folder, ".git"), location)) {
      throw new Error(`${path} belongs to Git and can't be changed`);
    }
    if (changes.includes(tool) && location.toLowerCase() === config) {
      throw new Error(`${path} says what agents may do, so only the user can change it`);
    }
  }
}
