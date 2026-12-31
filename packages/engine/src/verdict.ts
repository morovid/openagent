import { Decisions, type Output, StepName, StepResult, type Usage } from "@openagent/protocol";
import { z } from "zod";

const Named = z.string().trim().min(1);

/**
 * What an agent submits at the end of its work. Flatter than a `StepResult`, because not every
 * provider accepts a choice between object shapes in a tool's input.
 */
export const Verdict = z
  .object({
    verdict: z
      .enum(["pass", "fail", "unclear"])
      .describe(
        "pass: the task is done and holds up. fail: it isn't, or a problem was found. unclear: only the user can decide.",
      ),
    reason: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Why. Required for fail. For unclear, the question to ask the user."),
    texts: z
      .array(z.object({ name: Named, text: z.string() }))
      .optional()
      .describe("Results as short texts, such as an answer or a summary."),
    files: z
      .array(z.object({ name: Named, path: Named }))
      .optional()
      .describe("Results as files, by their path in the working folder."),
    returnTo: StepName.optional().describe(
      "Only when the task says so: the step that must fix the problem.",
    ),
    decisions: Decisions.optional().describe(
      "Only when the task asks for them: decisions about the rest of the run.",
    ),
  })
  .refine(({ verdict, reason }) => verdict === "pass" || reason !== undefined, {
    error: "Give a reason, unless the verdict is pass",
    path: ["reason"],
  });
export type Verdict = z.infer<typeof Verdict>;

export const verdictSchema = z.toJSONSchema(Verdict, { target: "draft-7", io: "input" });

export function toStepResult({ texts = [], files = [], ...verdict }: Verdict, usage: Usage) {
  const outputs: Output[] = [
    ...texts.map((text) => ({ kind: "text" as const, ...text })),
    ...files.map((file) => ({ kind: "file" as const, ...file })),
  ];
  return StepResult.parse({ ...verdict, outputs, usage });
}
