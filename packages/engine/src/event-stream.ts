import type { EventFilter, RunStore } from "./store.ts";

const batchSize = 200;
const heartbeatMs = 15_000;

/**
 * Writes saved events, then new ones as they happen, in the server-sent events format. Everything
 * is read from the store by position, so a slow or returning client misses and repeats nothing.
 */
export async function* eventStream(
  store: RunStore,
  filter: Pick<EventFilter, "after" | "runId">,
  signal: AbortSignal,
): AsyncGenerator<string> {
  let after = filter.after;
  let wake = () => {};
  let changed = false;
  const notify = () => {
    changed = true;
    wake();
  };
  const unsubscribe = store.onEvent(notify);
  signal.addEventListener("abort", notify);
  try {
    // Sends the headers right away, also when there is nothing to report yet.
    yield ": connected\n\n";
    while (!signal.aborted) {
      changed = false;
      const events = store.listEvents({ ...filter, after, limit: batchSize });
      for (const event of events) {
        after = event.seq;
        yield `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
      }
      if (events.length === batchSize || changed) continue;
      const timedOut = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(true), heartbeatMs);
        wake = () => {
          clearTimeout(timer);
          resolve(false);
        };
      });
      if (timedOut) yield ": still here\n\n";
    }
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", notify);
  }
}
