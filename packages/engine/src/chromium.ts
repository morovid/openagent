import { spawn } from "node:child_process";
import { glob, mkdir, readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { z } from "zod";

/*
 * Chromium's version without a window, which Playwright calls the headless shell. It is downloaded
 * when the first test browser starts, into OpenAgent's own folder, so the app stays smaller and
 * browsers of other Playwright projects are left alone.
 */

const playwright = dirname(createRequire(import.meta.url).resolve("playwright-core/package.json"));
const name = "chromium-headless-shell";

const Browsers = z.object({
  browsers: z.array(z.object({ name: z.string(), revision: z.string() })),
});

/** The program in `folder`, in the version that belongs to this version of Playwright. */
async function findChromium(folder: string): Promise<string | undefined> {
  const list = await readFile(join(playwright, "browsers.json"), "utf8");
  const wanted = Browsers.parse(JSON.parse(list)).browsers.find((browser) => browser.name === name);
  const own = join(folder, `${name.replaceAll("-", "_")}-${wanted?.revision}`);
  // Written last, so a download that was interrupted doesn't count.
  const complete = await stat(join(own, "INSTALLATION_COMPLETE")).catch(() => undefined);
  if (!complete) return undefined;
  for await (const file of glob("*/{chrome-headless-shell,headless_shell}", { cwd: own })) {
    return join(own, file);
  }
  return undefined;
}

/** Downloads it if needed. `OPENAGENT_CHROMIUM` names another program to use instead. */
export async function getChromium(folder: string, signal: AbortSignal): Promise<string> {
  if (process.env.OPENAGENT_CHROMIUM) return process.env.OPENAGENT_CHROMIUM;
  const found = await findChromium(folder);
  if (found) return found;
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await download(folder, signal);
  const program = await findChromium(folder);
  if (!program) throw new Error("The test browser was downloaded but can't be found");
  return program;
}

async function download(folder: string, signal: AbortSignal): Promise<void> {
  const child = spawn(process.execPath, [join(playwright, "cli.js"), "install", name], {
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: folder },
    stdio: ["ignore", "ignore", "pipe"],
    signal,
  });
  let problem = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    problem = (problem + text).slice(-2000);
  });
  const { promise, resolve, reject } = Promise.withResolvers<number | null>();
  child.once("error", reject).once("close", resolve);
  if ((await promise) !== 0) {
    throw new Error(`The test browser could not be downloaded:\n${problem.trim()}`);
  }
}
