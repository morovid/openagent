import { chmod, cp, mkdir, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { read, run } from "./run.ts";
import { appFolder, fetchNode, fetchTinyASR, repository, vendorFolder } from "./vendor.ts";

const { values } = parseArgs({ options: { sign: { type: "string", default: "-" } } });
if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error("The app can only be built on a Mac with Apple silicon");
}

const app = join(appFolder, "dist/OpenAgent.app");
const contents = join(app, "Contents");
const resources = join(contents, "Resources");

const [node] = await Promise.all([fetchNode(), fetchTinyASR()]);
await rm(app, { recursive: true, force: true });
await mkdir(resources, { recursive: true });
await Promise.all([buildSwift(), copyEngine(node)]);
await copyNode(node);
await cp(join(vendorFolder, "speech"), join(resources, "speech"), { recursive: true });
await writeInfo();
await sign(values.sign);
console.log(`Built ${app}`);

async function buildSwift(): Promise<void> {
  const options = ["build", "-c", "release", "--product", "OpenAgent", "--package-path", appFolder];
  await run("swift", options);
  const products = await read("swift", [...options, "--show-bin-path"]);
  await mkdir(join(contents, "MacOS"), { recursive: true });
  await cp(join(products, "OpenAgent"), join(contents, "MacOS/OpenAgent"));
}

/**
 * The engine with only the packages it needs at run time. It keeps the repository's layout, because
 * that is how its parts find each other.
 */
async function copyEngine(node: string): Promise<void> {
  const env = { ...process.env, PATH: `${join(node, "bin")}:${process.env.PATH}` };
  await run("npm", ["run", "build"], { cwd: repository, env });
  const engine = join(resources, "engine");
  const parts = [
    ...["package.json", "package-lock.json", ".npmrc", "packages/link"],
    ...["packages/engine/package.json", "packages/engine/dist"],
    ...["packages/protocol/package.json", "packages/protocol/dist"],
  ];
  for (const part of parts) {
    await cp(join(repository, part), join(engine, part), { recursive: true });
  }
  await run("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: engine, env });
  // Only of use to developers, and a good part of the size.
  for (const file of await files(engine)) {
    if (/\.(map|d\.[cm]?ts|tsbuildinfo)$/.test(file)) await rm(file);
  }
}

async function copyNode(node: string): Promise<void> {
  await mkdir(join(contents, "Helpers"));
  await cp(join(node, "bin/node"), join(contents, "Helpers/node"));
  await chmod(join(contents, "Helpers/node"), 0o755);
  await cp(join(node, "LICENSE"), join(resources, "node-license.txt"));
}

async function writeInfo(): Promise<void> {
  const { version } = JSON.parse(
    await readFile(join(repository, "packages/engine/package.json"), "utf8"),
  ) as { version: string };
  const info = {
    CFBundleDisplayName: "OpenAgent",
    CFBundleExecutable: "OpenAgent",
    CFBundleIdentifier: "com.morovid.openagent",
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: "OpenAgent",
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    LSApplicationCategoryType: "public.app-category.developer-tools",
    LSMinimumSystemVersion: "26.0",
    NSHighResolutionCapable: true,
  };
  const file = join(contents, "Info.plist");
  await writeFile(file, JSON.stringify(info));
  await run("plutil", ["-convert", "xml1", file]);
}

/** Signs from the inside out, as the signature of the app covers everything in it. */
async function sign(identity: string): Promise<void> {
  const codesign = (...files: string[]) =>
    run("codesign", ["--force", "--options", "runtime", "--sign", identity, ...files]);
  const libraries: string[] = [];
  // Node comes signed by its makers, with the permissions it needs to compile JavaScript.
  for (const file of await files(join(resources, "engine"))) {
    if (await isMachO(file)) libraries.push(file);
  }
  if (libraries.length > 0) await codesign(...libraries);
  await codesign(app);
  await run("codesign", ["--verify", "--deep", "--strict", app]);
}

async function files(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Programs and libraries for macOS, for one processor or several. */
async function isMachO(path: string): Promise<boolean> {
  const file = await open(path);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(8), 0, 8, 0);
    if (bytesRead < 8) return false;
    const magic = buffer.readUInt32BE(0);
    // Java classes start like a file for several processors, but have a large number after it.
    return magic === 0xcffaedfe || (magic === 0xcafebabe && buffer.readUInt32BE(4) < 20);
  } finally {
    await file.close();
  }
}
