import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { fetchImage } from "./container-images.ts";

const execute = promisify(execFile);
const source = join(import.meta.dirname, "../../link");
const compilerImage = "golang:1.27.5-alpine";

const builds = new Map<string, Promise<string>>();

/**
 * The folder with the program that connects a container to the engine. It is built the first time,
 * and again when its source changes. Needs no Go on this computer, but uses it when there is one.
 */
export function linkProgram(tool: string, cacheFolder: string): Promise<string> {
  let build = builds.get(cacheFolder);
  if (!build) {
    build = buildLink(tool, cacheFolder);
    builds.set(cacheFolder, build);
    build.catch(() => builds.delete(cacheFolder));
  }
  return build;
}

async function buildLink(tool: string, cacheFolder: string): Promise<string> {
  const hash = createHash("sha256").update(process.arch);
  for (const name of (await readdir(source)).sort()) {
    hash.update(name).update(await readFile(join(source, name)));
  }
  const target = join(cacheFolder, hash.digest("hex").slice(0, 16));
  if (await exists(join(target, "link"))) return target;

  // Another engine may build it at the same time, so it only appears once it is complete.
  const building = join(cacheFolder, `building-${randomUUID()}`);
  await mkdir(building, { recursive: true });
  const compile = ["build", "-trimpath", "-ldflags=-s -w", "-o"];
  const settings = {
    CGO_ENABLED: "0",
    GOOS: "linux",
    GOARCH: process.arch === "x64" ? "amd64" : process.arch,
  };
  try {
    if (await execute("go", ["version"]).catch(() => undefined)) {
      const env = { ...process.env, ...settings };
      await execute("go", [...compile, join(building, "link"), "."], { cwd: source, env });
    } else {
      await fetchImage(tool, compilerImage);
      await execute(tool, [
        "run",
        "--rm",
        ...["-v", `${source}:/source:ro`, "-v", `${building}:/target`, "-w", "/source"],
        ...Object.entries(settings).flatMap(([name, value]) => ["-e", `${name}=${value}`]),
        compilerImage,
        ...["go", ...compile, "/target/link", "."],
      ]);
    }
    await rename(building, target).catch(async (error: unknown) => {
      if (!(await exists(join(target, "link")))) throw error;
    });
  } finally {
    await rm(building, { recursive: true, force: true });
  }
  return target;
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
