import { fetchNode, fetchTinyASR } from "./vendor.ts";

await Promise.all([fetchNode(), fetchTinyASR()]);
