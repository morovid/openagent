import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { run } from "./run.ts";

export const appFolder = join(import.meta.dirname, "..");
export const repository = join(appFolder, "../..");
export const vendorFolder = join(appFolder, "vendor");

/** From https://nodejs.org/dist/v<version>/SHASUMS256.txt. Change it together with `.nvmrc`. */
const node = {
  version: "24.24.0",
  sha256: "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
};

/** The published package is older and has another licence, so this is a commit. */
const tinyASR = {
  repository: "https://github.com/dkaraush/tinyasr",
  commit: "17d480f8b9fba8cce6e46d91e4c66a339df0e00a",
};

/** Builds something in a folder of its own, and puts it in place only once it is complete. */
async function once(name: string, build: (folder: string) => Promise<void>): Promise<string> {
  const target = join(vendorFolder, name);
  if (existsSync(target)) return target;
  await mkdir(vendorFolder, { recursive: true });
  const building = await mkdtemp(join(vendorFolder, "building-"));
  try {
    await build(building);
    await rename(building, target);
  } finally {
    await rm(building, { recursive: true, force: true });
  }
  return target;
}

/** Node for the app, and for installing the engine's packages that have compiled parts. */
export async function fetchNode(): Promise<string> {
  const wanted = (await readFile(join(repository, ".nvmrc"), "utf8")).trim();
  if (wanted !== node.version) {
    throw new Error(`.nvmrc asks for Node ${wanted}, but the app's checksum is of ${node.version}`);
  }
  const name = `node-v${node.version}-darwin-arm64`;
  return once(name, async (folder) => {
    const response = await fetch(`https://nodejs.org/dist/v${node.version}/${name}.tar.gz`);
    if (!response.ok) throw new Error(`Node can't be downloaded (${response.status})`);
    const archive = Buffer.from(await response.arrayBuffer());
    const sha256 = createHash("sha256").update(archive).digest("hex");
    if (sha256 !== node.sha256) throw new Error("The downloaded Node has a wrong checksum");
    const file = join(folder, "node.tar.gz");
    await writeFile(file, archive);
    await run("tar", ["-xzf", file, "-C", folder, "--strip-components", "1"]);
    await rm(file);
  });
}

/**
 * TinyASR as a library for the app, with its English model. Git checks that the files are those of
 * the commit, and gets only the ones that are needed.
 */
export async function fetchTinyASR(): Promise<void> {
  const source = await once(`tinyasr-${tinyASR.commit.slice(0, 12)}`, async (folder) => {
    const git = (...args: string[]) => run("git", ["-C", folder, ...args]);
    await git("init", "--quiet");
    await git("remote", "add", "origin", tinyASR.repository);
    await git(
      ...["sparse-checkout", "set", "--no-cone", "/src", "/include", "/Cargo.toml", "/LICENSE"],
      ...["/models/en.tzf.gz", "/models/silero_vad.onnx.gz"],
    );
    await git("fetch", "--quiet", "--depth=1", "--filter=blob:none", "origin", tinyASR.commit);
    await git("checkout", "--quiet", "FETCH_HEAD");

    await run(
      "cargo",
      ["build", "--release", "--lib", "--features", "c-api", "--target", "aarch64-apple-darwin"],
      { cwd: folder, env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: "26.0" } },
    ).catch((error: Error) => {
      throw new Error(`${error.message}. TinyASR needs Rust, see the README`);
    });
    const library = join(folder, "libtinyasr.a");
    await cp(join(folder, "target/aarch64-apple-darwin/release/libtinyasr.a"), library);
    await rm(join(folder, "target"), { recursive: true });

    const headers = join(folder, "headers");
    await mkdir(headers);
    await cp(join(folder, "include/tinyasr.h"), join(headers, "tinyasr.h"));
    await writeFile(
      join(headers, "module.modulemap"),
      'module TinyASR {\n    header "tinyasr.h"\n    export *\n}\n',
    );
    await run("xcodebuild", [
      "-create-xcframework",
      ...["-library", library, "-headers", headers],
      ...["-output", join(folder, "TinyASR.xcframework")],
    ]);

    await mkdir(join(folder, "speech"));
    for (const name of ["en.tzf", "silero_vad.onnx"]) {
      await pipeline(
        createReadStream(join(folder, "models", `${name}.gz`)),
        createGunzip(),
        createWriteStream(join(folder, "speech", name)),
      );
    }
    await cp(join(folder, "LICENSE"), join(folder, "speech", "LICENSE"));
    await rm(join(folder, "models"), { recursive: true });
  });
  // At fixed paths, for Package.swift and the tests.
  for (const name of ["TinyASR.xcframework", "speech"]) {
    await rm(join(vendorFolder, name), { recursive: true, force: true });
    await cp(join(source, name), join(vendorFolder, name), { recursive: true });
  }
}
