import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    globalSetup: [
      "packages/engine/test/prepare-containers.ts",
      "packages/engine/test/prepare-chromium.ts",
    ],
    testTimeout: 30_000,
    expect: { poll: { timeout: 10_000 } },
  },
});
