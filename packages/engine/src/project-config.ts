import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { Site } from "./allowed-sites.ts";

/** Agents can read this file but not change it, because it says what they may do. */
export const projectConfigFile = ".openagent/config.json";

/** Settings this version doesn't know are kept out of the way, not refused. */
const ProjectConfig = z.looseObject({
  network: z
    .strictObject({
      /** Sites that agents' commands may reach, besides the package registries. */
      allow: z.array(Site).default([]),
    })
    .default({ allow: [] }),
});
export type ProjectConfig = z.infer<typeof ProjectConfig>;

export async function readProjectConfig(folder: string): Promise<ProjectConfig> {
  const file = join(folder, projectConfigFile);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return ProjectConfig.parse({});
    throw error;
  }
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON`);
  }
  const parsed = ProjectConfig.safeParse(content);
  if (!parsed.success) throw new Error(`${file} can't be used:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
