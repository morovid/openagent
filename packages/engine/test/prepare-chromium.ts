import { fileURLToPath } from "node:url";
import { getChromium } from "../src/chromium.ts";

/** One download for all tests, kept for the next time. Without it, each test would make its own. */
export default async function prepare(): Promise<void> {
  const folder = fileURLToPath(new URL("../../../node_modules/.cache/browsers", import.meta.url));
  process.env.OPENAGENT_CHROMIUM = await getChromium(folder, new AbortController().signal);
}
