import { z } from "zod";
import {
  Answer,
  CreateRun,
  Increment,
  Question,
  RunMode,
  SiteRequest,
  StepName,
  StepResult,
} from "./run.ts";

/** Identifies one execution of a step within a run. */
const stepExecution = {
  step: StepName,
  /** Missing for steps outside the increment loop. */
  incrementId: z.string().min(1).optional(),
  /** Starts at 1. */
  attempt: z.int().positive(),
  /** Counts all step executions of the run. A step repeated after a crash keeps its number. */
  execution: z.int().positive().optional(),
};

/** What an agent does while it works. Meant for people to follow along, not for decisions. */
export const AgentActivity = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({
    kind: z.literal("tool"),
    tool: z.string().min(1),
    /** What the tool is used on, such as a path or a command. */
    target: z.string().optional(),
  }),
  z.object({ kind: z.literal("tool-failed"), tool: z.string().min(1), reason: z.string() }),
  /** A command tried to reach a site that isn't allowed. */
  z.object({ kind: z.literal("site-refused"), site: z.string().min(1) }),
  /** The model could not be reached, and is tried again. */
  z.object({ kind: z.literal("retry"), reason: z.string() }),
]);
export type AgentActivity = z.infer<typeof AgentActivity>;

/** What happened. New kinds may be added, existing ones only gain optional fields. */
export const EventBody = z.discriminatedUnion("type", [
  z.object({ type: z.literal("run.created"), ...CreateRun.shape }),
  z.object({ type: z.literal("run.started") }),
  z.object({ type: z.literal("run.mode-chosen"), mode: RunMode }),
  z.object({ type: z.literal("run.finished") }),
  z.object({ type: z.literal("run.stopped") }),
  z.object({ type: z.literal("increments.changed"), increments: z.array(Increment) }),
  z.object({ type: z.literal("step.started"), ...stepExecution, model: z.string().optional() }),
  z.object({
    type: z.literal("step.finished"),
    ...stepExecution,
    durationMs: z.number().nonnegative(),
    result: StepResult,
  }),
  z.object({ type: z.literal("step.activity"), ...stepExecution, activity: AgentActivity }),
  z.object({ type: z.literal("question.asked"), question: Question }),
  z.object({ type: z.literal("question.answered"), answer: Answer }),
  z.object({
    type: z.literal("site.requested"),
    request: SiteRequest.omit({ status: true }),
  }),
  z.object({
    type: z.literal("site.decided"),
    requestId: z.string().min(1),
    allow: z.boolean(),
  }),
  z.object({ type: z.literal("browser.opened"), url: z.string() }),
  /** Missing when the run ends first. */
  z.object({
    type: z.literal("browser.closed"),
    /** Only when it closed by itself. */
    reason: z.string().optional(),
  }),
  /** Something the page wrote to its console, or an error that nothing in it handled. */
  z.object({
    type: z.literal("browser.console"),
    level: z.enum(["debug", "info", "warning", "error"]),
    text: z.string(),
  }),
  z.object({
    type: z.literal("browser.request-failed"),
    method: z.string().min(1),
    url: z.string(),
    /** Missing when there was no answer. */
    status: z.int().optional(),
    reason: z.string(),
  }),
  z.object({
    type: z.literal("browser.screenshot"),
    /** For `GET /runs/:id/screenshots/:name`. */
    name: z.string().min(1),
    url: z.string(),
  }),
]);
export type EventBody = z.infer<typeof EventBody>;

export const Event = z.object({
  /** Increases over all runs, so one number marks a position in the whole log. */
  seq: z.int().positive(),
  runId: z.string().min(1),
  at: z.iso.datetime(),
  body: EventBody,
});
export type Event = z.infer<typeof Event>;
