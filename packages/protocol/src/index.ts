import { z } from "zod";

export * from "./browser.ts";
export * from "./event.ts";
export * from "./run.ts";

/** Answer to `GET /status`. */
export const EngineStatus = z.object({
  version: z.string(),
  pid: z.int().positive(),
  startedAt: z.iso.datetime(),
  /** The `seq` of the newest saved event. Following from here gives only what is new. */
  lastEvent: z.int().nonnegative().optional(),
});
export type EngineStatus = z.infer<typeof EngineStatus>;

/** What a running engine writes to disk so that local clients can find it. */
export const EngineConnection = z.object({
  url: z.url(),
  token: z.string().min(1),
  pid: z.int().positive(),
});
export type EngineConnection = z.infer<typeof EngineConnection>;

/** Body of every error response. */
export const ErrorResponse = z.object({ error: z.string() });
export type ErrorResponse = z.infer<typeof ErrorResponse>;
