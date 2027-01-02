import type { EventBody } from "@openagent/protocol";

/** A run after its creation, using every other kind of event at least once. */
export const sampleRun: EventBody[] = [
  { type: "run.started" },
  { type: "step.started", step: "intake", attempt: 1, model: "example/small" },
  { type: "run.mode-chosen", mode: "feature" },
  {
    type: "step.finished",
    step: "intake",
    attempt: 1,
    durationMs: 1200,
    result: {
      verdict: "pass",
      outputs: [],
      usage: { reported: true, inputTokens: 900, outputTokens: 40, cacheReadTokens: 100 },
    },
  },
  {
    type: "question.asked",
    question: {
      id: "q1",
      step: "approve",
      kind: "approval",
      text: "Build this?",
      options: [{ id: "yes", label: "Build it" }],
      allowsText: true,
    },
  },
  { type: "question.answered", answer: { questionId: "q1", optionId: "yes" } },
  {
    type: "increments.changed",
    increments: [{ id: "i1", title: "Search notes", status: "active" }],
  },
  { type: "step.started", step: "commands", incrementId: "i1", attempt: 1 },
  {
    type: "step.finished",
    step: "commands",
    incrementId: "i1",
    attempt: 1,
    durationMs: 300.5,
    result: {
      verdict: "fail",
      reason: "src/app.ts(3,1): error TS2304",
      returnTo: "build",
      outputs: [{ kind: "file", name: "Type check", path: "logs/types.txt" }],
      usage: { reported: false },
    },
  },
  {
    type: "increments.changed",
    increments: [{ id: "i1", title: "Search notes", status: "verified" }],
  },
  { type: "browser.opened", url: "http://localhost:3000/" },
  { type: "browser.console", level: "error", text: "Error: broken" },
  {
    type: "browser.request-failed",
    method: "GET",
    url: "http://localhost:3000/api",
    status: 500,
    reason: "Internal Server Error",
  },
  { type: "browser.screenshot", name: "first.png", url: "http://localhost:3000/" },
  { type: "browser.closed" },
  { type: "run.finished" },
];
