import { execFileSync } from "node:child_process";
import { linkProgram } from "../src/link-program.ts";
import { hasContainers, image, linkFolder, tool } from "./container-tool.ts";

/** Fetches and builds what containers need before any test, so that no test has to wait for it. */
export default async function prepare(): Promise<void> {
  if (!hasContainers) return;
  await linkProgram(tool, linkFolder);
  try {
    execFileSync(tool, ["image", "inspect", image], { stdio: "ignore" });
  } catch {
    execFileSync(tool, ["image", "pull", image], { stdio: "ignore" });
  }
}
