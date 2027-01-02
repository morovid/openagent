import { z } from "zod";

export const RunMode = z.enum(["feature", "change", "bug"]);
export type RunMode = z.infer<typeof RunMode>;

/** Every step of the flow. Projects configure steps but can't add or remove them. */
export const StepName = z.enum([
  "intake",
  "spec",
  "investigate",
  "design",
  "approve",
  "split",
  "build",
  "write-tests",
  "commands",
  "judge",
  "test-the-tests",
  "review",
  "qa",
  "check-whole",
  "decide",
  "finish",
]);
export type StepName = z.infer<typeof StepName>;

const count = z.int().nonnegative();

/** Tokens a step used. Some agents, such as subscription ones, don't report them. */
export const Usage = z.discriminatedUnion("reported", [
  z.object({
    reported: z.literal(true),
    inputTokens: count,
    outputTokens: count,
    reasoningTokens: count.optional(),
    cacheReadTokens: count.optional(),
    cacheWriteTokens: count.optional(),
  }),
  z.object({ reported: z.literal(false) }),
]);
export type Usage = z.infer<typeof Usage>;

/** Something a step produced: short text, or a file by its path. */
export const Output = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), name: z.string().min(1), text: z.string() }),
  z.object({ kind: z.literal("file"), name: z.string().min(1), path: z.string().min(1) }),
]);
export type Output = z.infer<typeof Output>;

const stepResultBase = {
  outputs: z.array(Output),
  usage: Usage,
};

/** What a passing step found out that changes the path of the run. */
export const Decisions = z.object({
  mode: RunMode.optional(),
  /** Small work skips the split, and needs no approval unless the spec says so. */
  small: z.boolean().optional(),
  needsApproval: z.boolean().optional(),
  changesInterface: z.boolean().optional(),
  /** Titles of the increments, in the order they are built. */
  increments: z.array(z.string().trim().min(1)).min(1).optional(),
});
export type Decisions = z.infer<typeof Decisions>;

/** What every step hands back to the flow. */
export const StepResult = z.discriminatedUnion("verdict", [
  z.object({
    verdict: z.literal("pass"),
    reason: z.string().optional(),
    decisions: Decisions.optional(),
    ...stepResultBase,
  }),
  z.object({
    verdict: z.literal("fail"),
    /** Handed to the step that gets the work back. */
    reason: z.string().trim().min(1, "A failed step must give a reason"),
    /** Where the work goes, when the step itself can tell, such as the judge. */
    returnTo: StepName.optional(),
    ...stepResultBase,
  }),
  z.object({
    verdict: z.literal("unclear"),
    /** The question the user has to answer before the step can decide. */
    reason: z.string().trim().min(1, "An unclear step must say what it needs to know"),
    ...stepResultBase,
  }),
]);
export type StepResult = z.infer<typeof StepResult>;

export const Increment = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  status: z.enum(["pending", "active", "verified"]),
});
export type Increment = z.infer<typeof Increment>;

/** Something only the user can answer. The run waits until they do. */
export const Question = z.object({
  id: z.string().min(1),
  step: StepName,
  kind: z.enum(["approval", "clarification", "limit-reached", "final-decision"]),
  text: z.string().min(1),
  options: z.array(z.object({ id: z.string().min(1), label: z.string().min(1) })),
  allowsText: z.boolean(),
});
export type Question = z.infer<typeof Question>;

export const Answer = z
  .object({
    questionId: z.string().min(1),
    optionId: z.string().min(1).optional(),
    text: z.string().trim().min(1).optional(),
  })
  .refine((answer) => answer.optionId !== undefined || answer.text !== undefined, {
    error: "An answer needs an option or text",
  });
export type Answer = z.infer<typeof Answer>;

/** An agent's wish to reach a site that the project doesn't allow. Only the user can decide. */
export const SiteRequest = z.object({
  id: z.string().min(1),
  step: StepName,
  /** Such as `example.com`, `*.example.com` or `example.com:8443`. */
  site: z.string().min(1),
  /** The agent's own words, so not to be trusted blindly. */
  reason: z.string(),
  status: z.enum(["open", "allowed", "denied"]),
});
export type SiteRequest = z.infer<typeof SiteRequest>;

/** Body of `POST /runs/:id/site-requests/:requestId`. It counts for the rest of the run. */
export const SiteDecision = z.object({ allow: z.boolean() });
export type SiteDecision = z.infer<typeof SiteDecision>;

export const RunStatus = z.enum(["created", "running", "waiting", "finished", "stopped"]);
export type RunStatus = z.infer<typeof RunStatus>;

/** The current state of a run. It is always derived from the run's events. */
export const Run = z.object({
  id: z.string().min(1),
  project: z.string().min(1),
  request: z.string().min(1),
  /** Unknown until the user or the intake step decides. */
  mode: RunMode.optional(),
  status: RunStatus,
  increments: z.array(Increment),
  /** The open question while the status is `waiting`. */
  question: Question.optional(),
  /** Can be open while the run works, because only the agent that asked waits. */
  siteRequests: z.array(SiteRequest).default([]),
  /** The test browser, while it is open. */
  browser: z.object({ url: z.string() }).optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Run = z.infer<typeof Run>;

/** Body of `POST /runs`. */
export const CreateRun = z.object({
  project: z.string().startsWith("/", "The project must be an absolute path"),
  request: z.string().trim().min(1, "The request is empty"),
  mode: RunMode.optional(),
});
export type CreateRun = z.infer<typeof CreateRun>;
