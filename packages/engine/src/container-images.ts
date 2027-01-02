import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
const platform = `linux/${process.arch === "x64" ? "amd64" : process.arch}`;

/** Downloads an image, unless it is there already. Returns its details. */
export async function fetchImage(
  tool: string,
  image: string,
  options: { signal?: AbortSignal } = {},
): Promise<unknown> {
  const inspect = async () =>
    JSON.parse((await execute(tool, ["image", "inspect", image], options)).stdout) as unknown;
  try {
    return await inspect();
  } catch {
    options.signal?.throwIfAborted();
  }
  const pull = ["image", "pull"];
  try {
    // Apple's tool would otherwise store it for every kind of processor, which takes many gigabytes.
    await execute(tool, [...pull, "--platform", platform, image], options);
  } catch {
    options.signal?.throwIfAborted();
    // Some images only exist for another processor, and can be emulated.
    await execute(tool, [...pull, image], options);
  }
  return inspect();
}
