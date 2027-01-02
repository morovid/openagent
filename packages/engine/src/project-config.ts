import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { Site } from "./allowed-sites.ts";

/** Agents can read this file but not change it, because it says what they may do. */
export const projectConfigFile = ".openagent/config.json";

/** The name of the container that runs the agent's commands. */
export const commandContainer = "agent";

const defaultImage = "node:24-bookworm";

const Name = z
  .string()
  .regex(/^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$/, "Use lower-case letters, digits and dashes")
  .refine((name) => ![commandContainer, "localhost"].includes(name), "This name is taken");

const Service = z.strictObject({
  image: z.string().min(1),
  /** What to run instead of the image's own program. */
  command: z.array(z.string()).min(1).optional(),
  environment: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).default({}),
  /** It is ready once all of them accept connections, and `ready` succeeds. */
  ports: z.array(z.int().min(1).max(65_535)).default([]),
  /** Runs inside the service. */
  ready: z.array(z.string()).min(1).optional(),
  /** Gives it the agent's working folder, for services that run the project's own code. */
  project: z.boolean().default(false),
});
export type Service = z.infer<typeof Service>;

/** Settings this version doesn't know are kept out of the way, not refused. */
export const ProjectConfig = z.looseObject({
  network: z
    .strictObject({
      /** Sites that agents' commands may reach, besides the package registries. */
      allow: z.array(Site).default([]),
    })
    .default({ allow: [] }),
  commands: z
    .strictObject({
      /** What agents' commands run in. It needs the project's tools, such as Node and Git. */
      image: z.string().min(1).default(defaultImage),
      /** Runs commands on the Mac itself, for projects that need Xcode. */
      macOS: z.boolean().default(false),
    })
    .default({ image: defaultImage, macOS: false }),
  /** Containers that each agent gets for itself, such as a database. Started in this order. */
  services: z.record(Name, Service).default({}),
});
export type ProjectConfig = z.infer<typeof ProjectConfig>;

export const defaultSettings: ProjectConfig = ProjectConfig.parse({});

export async function readProjectConfig(folder: string): Promise<ProjectConfig> {
  const file = join(folder, projectConfigFile);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultSettings;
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
