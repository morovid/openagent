import { writeFile } from "node:fs/promises";
import { protocolInSwift, swiftFile } from "./protocol-in-swift.ts";

await writeFile(swiftFile, protocolInSwift());
