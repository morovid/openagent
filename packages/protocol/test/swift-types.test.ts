import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { z } from "zod";
import { protocolInSwift, swiftFile } from "../scripts/protocol-in-swift.ts";
import { swiftTypes } from "../scripts/swift-types.ts";

test("the app's Swift types match the protocol", async () => {
  const saved = await readFile(swiftFile, "utf8");
  expect(saved, 'Run "npm run swift-types"').toBe(protocolInSwift());
});

test("refuses a format it can't translate", () => {
  expect(() => swiftTypes({ Price: z.object({ amount: z.bigint() }) }, [])).toThrow(
    "No Swift type for bigint (Amount)",
  );
});
