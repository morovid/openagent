import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { isAllowed } from "../src/allowed-sites.ts";
import { readProjectConfig } from "../src/project-config.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "openagent-config-"));
  await mkdir(join(folder, ".openagent"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));
const write = (text: string) => writeFile(join(folder, ".openagent", "config.json"), text);

test("a project without settings allows no extra sites", async () => {
  expect((await readProjectConfig(folder)).network.allow).toEqual([]);
});

test("a project lists its sites, and may hold settings of later versions", async () => {
  await write(JSON.stringify({ network: { allow: ["GitHub.com"] }, later: 1 }));
  expect(await readProjectConfig(folder)).toMatchObject({
    network: { allow: ["github.com"] },
    later: 1,
  });
});

test("a project lists its services", async () => {
  const db = { image: "postgres:18", ports: [5432] };
  await write(JSON.stringify({ services: { db } }));
  expect(await readProjectConfig(folder)).toMatchObject({
    commands: { image: "node:24-bookworm", macOS: false },
    services: { db: { ...db, environment: {}, project: false } },
  });
});

test.each([
  '{"services":{"agent":{"image":"x"}}}',
  '{"services":{"my db":{"image":"x"}}}',
  "{",
  '{"network":{"allow":["https://a.example/x"]}}',
  '{"network":{"alow":[]}}',
])("broken settings are refused: %s", async (text) => {
  await write(text);
  await expect(readProjectConfig(folder)).rejects.toThrow("config.json");
});

test.each([
  ["example.com", "example.com", 443, true],
  ["example.com", "EXAMPLE.com.", 80, true],
  ["example.com", "www.example.com", 443, false],
  ["example.com", "badexample.com", 443, false],
  ["example.com", "example.com", 22, false],
  ["example.com:8443", "example.com", 8443, true],
  ["example.com:8443", "example.com", 443, false],
  ["*.example.com", "a.b.example.com", 443, true],
  ["*.example.com", "example.com", 443, false],
  ["*.example.com", "badexample.com", 443, false],
])("the entry %s lets %s:%i through: %s", (site, host, port, allowed) => {
  expect(isAllowed([site], host, port)).toBe(allowed);
});
