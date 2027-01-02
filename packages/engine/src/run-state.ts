import type { Event, Run } from "@openagent/protocol";

/** An event that can't be saved, because it is invalid or doesn't fit the run's state. */
export class RejectedEvent extends Error {}

/**
 * Applies one event to a run. This is the only place where a run changes, so replaying its events
 * always gives the same run. Throws when the event can't follow the current state.
 */
export function applyEvent(run: Run | undefined, { runId, at, body }: Event): Run {
  if (body.type === "run.created") {
    if (run) throw new RejectedEvent(`Run ${runId} already exists`);
    const { type: _, ...details } = body;
    return {
      id: runId,
      ...details,
      status: "created",
      increments: [],
      siteRequests: [],
      createdAt: at,
      updatedAt: at,
    };
  }
  if (!run) throw new RejectedEvent(`Run ${runId} does not exist`);
  if (run.status === "finished" || run.status === "stopped") {
    throw new RejectedEvent(`Run ${runId} has already ${run.status}`);
  }

  const { question, ...rest } = run;
  const { browser: _, ...withoutBrowser } = run;
  const next: Run = { ...run, updatedAt: at };
  switch (body.type) {
    case "run.started":
      if (run.status !== "created") throw new RejectedEvent(`Run ${runId} has already started`);
      return { ...next, status: "running" };
    case "run.mode-chosen":
      return { ...next, mode: body.mode };
    case "run.finished":
    case "run.stopped":
      delete rest.browser;
      return {
        ...rest,
        updatedAt: at,
        status: body.type === "run.finished" ? "finished" : "stopped",
      };
    case "increments.changed":
      return { ...next, increments: body.increments };
    case "question.asked":
      if (question)
        throw new RejectedEvent(`Run ${runId} already waits for question ${question.id}`);
      return { ...next, status: "waiting", question: body.question };
    case "question.answered": {
      const { questionId, optionId, text } = body.answer;
      if (question?.id !== questionId)
        throw new RejectedEvent(`Question ${questionId} is not open`);
      if (optionId !== undefined && !question.options.some((option) => option.id === optionId)) {
        throw new RejectedEvent(`Question ${questionId} has no option ${optionId}`);
      }
      if (text !== undefined && !question.allowsText) {
        throw new RejectedEvent(`Question ${questionId} doesn't take text`);
      }
      return { ...rest, updatedAt: at, status: "running" };
    }
    case "site.requested":
      return {
        ...next,
        siteRequests: [...run.siteRequests, { ...body.request, status: "open" }],
      };
    case "site.decided": {
      const { requestId, allow } = body;
      if (!run.siteRequests.some(({ id, status }) => id === requestId && status === "open")) {
        throw new RejectedEvent(`Site request ${requestId} is not open`);
      }
      const status = allow ? "allowed" : "denied";
      return {
        ...next,
        siteRequests: run.siteRequests.map((request) =>
          request.id === requestId ? { ...request, status } : request,
        ),
      };
    }
    case "browser.opened":
      return { ...next, browser: { url: body.url } };
    case "browser.closed":
      return { ...withoutBrowser, updatedAt: at };
    case "step.started":
    case "step.activity":
    case "step.finished":
    case "browser.console":
    case "browser.request-failed":
    case "browser.screenshot":
      return next;
  }
}
