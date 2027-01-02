import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { findProviderKeys, loadProviders } from "../src/providers.ts";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "openagent-providers-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

test("a key comes from the environment first, then from the Keychain", async () => {
  const saved: Record<string, string> = { anthropic: "saved-a", google: "saved-g" };
  const environment = { ANTHROPIC_API_KEY: "variable-a", OPENAI_API_KEY: " " };
  expect(await findProviderKeys(environment, async (provider) => saved[provider])).toEqual({
    anthropic: "variable-a",
    google: "saved-g",
  });
});

test("providers.json adds providers, and settings to known ones", async () => {
  const local = { package: "x", settings: { baseURL: "http://localhost:1/v1" }, models: { m: {} } };
  const openai = { settings: { baseURL: "https://proxy.example" } };
  await writeFile(join(home, "providers.json"), JSON.stringify({ local, openai }));
  expect(await loadProviders(home, async () => ({ openai: "key" }))).toEqual({
    local,
    openai: { settings: { apiKey: "key", baseURL: "https://proxy.example" } },
  });
});

test("a broken providers.json is named", async () => {
  await writeFile(join(home, "providers.json"), "{");
  await expect(loadProviders(home, async () => ({}))).rejects.toThrow("providers.json");
});
