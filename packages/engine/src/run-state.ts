import type { Event, Run } from "@openagent/protocol";

/**
 * Applies one event to a run. This is the only place where a run changes, so replaying its events
 * always gives the same run. Throws when the event can't follow the current state.
 */
export function applyEvent(run: Run | undefined, { runId, at, body }: Event): Run {
  if (body.type === "run.created") {
    if (run) throw new Error(`Run ${runId} already exists`);
    const { type: _, ...details } = body;
    return {
      id: runId,
      ...details,
      status: "created",
      increments: [],
      createdAt: at,
      updatedAt: at,
    };
  }
  if (!run) throw new Error(`Run ${runId} does not exist`);
  if (run.status === "finished" || run.status === "stopped") {
    throw new Error(`Run ${runId} has already ${run.status}`);
  }

  const { question, ...rest } = run;
  const next: Run = { ...run, updatedAt: at };
  switch (body.type) {
    case "run.started":
      if (run.status !== "created") throw new Error(`Run ${runId} has already started`);
      return { ...next, status: "running" };
    case "run.mode-chosen":
      return { ...next, mode: body.mode };
    case "run.finished":
    case "run.stopped":
      return {
        ...rest,
        updatedAt: at,
        status: body.type === "run.finished" ? "finished" : "stopped",
      };
    case "increments.changed":
      return { ...next, increments: body.increments };
    case "question.asked":
      if (question) throw new Error(`Run ${runId} already waits for question ${question.id}`);
      return { ...next, status: "waiting", question: body.question };
    case "question.answered": {
      const { questionId, optionId, text } = body.answer;
      if (question?.id !== questionId) throw new Error(`Question ${questionId} is not open`);
      if (optionId !== undefined && !question.options.some((option) => option.id === optionId)) {
        throw new Error(`Question ${questionId} has no option ${optionId}`);
      }
      if (text !== undefined && !question.allowsText) {
        throw new Error(`Question ${questionId} doesn't take text`);
      }
      return { ...rest, updatedAt: at, status: "running" };
    }
    case "step.started":
    case "step.finished":
      return next;
  }
}
