import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** Small, and the same for all tests, so that it is fetched once. */
export const image = "node:24-alpine";

/** Kept between tests, because building the program takes a while. */
export const linkFolder = join(import.meta.dirname, "../../../node_modules/.cache/openagent-link");

export const tool = process.platform === "darwin" ? "container" : "docker";
const list =
  tool === "docker" ? ["ps", "--all", "--format", "{{.Names}}"] : ["ls", "--all", "--quiet"];

/** Tests of containers are skipped where there are none, except in GitHub's check. */
export const hasContainers = process.env.CI === "true" || works();

function works(): boolean {
  try {
    allContainers();
    return true;
  } catch {
    console.warn(`Tests of containers are skipped, because \`${tool}\` isn't installed or running`);
    return false;
  }
}

export function allContainers(): string[] {
  return execFileSync(tool, list, { encoding: "utf8", stdio: "pipe" }).split("\n");
}

/** The containers of this process that exist, running or not. */
export const ownContainers = () =>
  allContainers().filter((name) => name.startsWith(`openagent-agent-${process.pid}-`));
