import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

/** The providers OpenAgent looks for a key for, and the variable that holds it in development. */
export const keyVariables = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
} as const;

export const keychainService = "openagent";

export type KeychainReader = (provider: string) => Promise<string | undefined>;

/** Reads a key saved with `security add-generic-password -s openagent -a <provider> -w`. */
export const readKeychain: KeychainReader = async (provider) => {
  if (process.platform !== "darwin") return undefined;
  const find = ["find-generic-password", "-s", keychainService, "-a", provider, "-w"];
  try {
    const { stdout } = await promisify(execFile)("/usr/bin/security", find);
    return stdout.trim() || undefined;
  } catch (error) {
    // 44 means there is no such item. Anything else, such as a refused prompt, needs attention.
    if ((error as { code?: unknown }).code === 44) return undefined;
    throw new Error(`The key for ${provider} could not be read from the Keychain`);
  }
};

/** The keys that are set, by provider. An environment variable wins over the Keychain. */
export async function findProviderKeys(
  environment: NodeJS.ProcessEnv = process.env,
  keychain: KeychainReader = readKeychain,
): Promise<Record<string, string>> {
  const keys: Record<string, string> = {};
  for (const [provider, variable] of Object.entries(keyVariables)) {
    const key = environment[variable]?.trim() || (await keychain(provider));
    if (key) keys[provider] = key;
  }
  return keys;
}

/** Settings of a provider in OpenCode's format. A key is enough for the providers it knows. */
const ProviderSettings = z.looseObject({
  package: z.string().optional(),
  settings: z.looseObject({ apiKey: z.string(), baseURL: z.string() }).partial().optional(),
  models: z.record(z.string(), z.looseObject({})).optional(),
});
export type ProviderSettings = z.infer<typeof ProviderSettings>;
export type Providers = Record<string, ProviderSettings>;

/** Other providers, such as a model server on this computer, come from `providers.json`. */
async function readProvidersFile(home: string): Promise<Providers> {
  const file = join(home, "providers.json");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    return z.record(z.string(), ProviderSettings).parse(JSON.parse(text));
  } catch (error) {
    const problem = error instanceof z.ZodError ? z.prettifyError(error) : "It is not valid JSON";
    throw new Error(`${file} can't be used:\n${problem}`);
  }
}

/** Every provider that can be used, with its key. */
export async function loadProviders(
  home: string,
  keys: () => Promise<Record<string, string>> = findProviderKeys,
): Promise<Providers> {
  const providers = await readProvidersFile(home);
  for (const [provider, apiKey] of Object.entries(await keys())) {
    const known = providers[provider];
    providers[provider] = { ...known, settings: { apiKey, ...known?.settings } };
  }
  return providers;
}
