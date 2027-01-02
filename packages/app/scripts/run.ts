import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";

interface Options {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** Runs a program and shows what it prints. */
export async function run(program: string, args: string[], options: Options = {}): Promise<void> {
  const child = spawn(program, args, { stdio: "inherit", ...options });
  const [code, signal] = await once(child, "close");
  if (code !== 0) throw new Error(`${program} ${args[0]} failed (${signal ?? code})`);
}

/** Runs a program and returns what it prints. */
export async function read(program: string, args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)(program, args);
  return stdout.trim();
}
