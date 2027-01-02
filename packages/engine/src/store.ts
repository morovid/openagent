import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type Answer,
  type CreateRun,
  Event,
  EventBody,
  Run,
  type StepResult,
} from "@openagent/protocol";
import { z } from "zod";
import { applyEvent, RejectedEvent } from "./run-state.ts";

/** Each entry moves the database one version up. Never edit an entry that has shipped. */
const migrations = [
  `
  CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    at TEXT NOT NULL,
    body TEXT NOT NULL
  ) STRICT;
  CREATE INDEX events_by_run ON events (run_id, seq);
  CREATE TRIGGER events_no_update BEFORE UPDATE ON events
    BEGIN SELECT RAISE(ABORT, 'Events are append-only'); END;
  CREATE TRIGGER events_no_delete BEFORE DELETE ON events
    BEGIN SELECT RAISE(ABORT, 'Events are append-only'); END;

  -- The latest state of each run. It can be rebuilt from the events.
  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    created_seq INTEGER NOT NULL,
    state TEXT NOT NULL
  ) STRICT;
  `,
];

interface EventRow {
  seq: number;
  run_id: string;
  at: string;
  body: string;
}

export interface EventFilter {
  /** Only events later than this position. */
  after: number;
  runId?: string | undefined;
  limit?: number;
}

/** Creates the file for its owner only. SQLite gives its side files the same permissions. */
export function privateFile(home: string, name: string): string {
  const file = join(home, name);
  closeSync(openSync(file, "a", 0o600));
  return file;
}

export class RunStore {
  readonly #db: DatabaseSync;
  readonly #changes = new EventEmitter().setMaxListeners(0);

  constructor(home: string) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(privateFile(home, "runs.db"), { timeout: 5_000 });
    try {
      this.#db.exec("PRAGMA journal_mode = WAL");
      this.#migrate();
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  #migrate(): void {
    this.#transaction(() => {
      const row = this.#db.prepare("PRAGMA user_version").get() as { user_version: number };
      if (row.user_version > migrations.length) {
        throw new Error("The run history was saved by a newer version of OpenAgent");
      }
      for (const migration of migrations.slice(row.user_version)) this.#db.exec(migration);
      this.#db.exec(`PRAGMA user_version = ${migrations.length}`);
    });
  }

  #transaction<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  createRun(details: CreateRun): Run {
    const id = randomUUID();
    this.append(id, { type: "run.created", ...details });
    return this.getRun(id) as Run;
  }

  /** Saves an event together with the state it leads to. Throws and saves nothing if invalid. */
  append(runId: string, body: EventBody): Event {
    const parsed = EventBody.safeParse(body);
    if (!parsed.success) {
      throw new RejectedEvent(`Invalid ${body.type} event:\n${z.prettifyError(parsed.error)}`);
    }
    const event = this.#transaction(() => {
      const at = new Date().toISOString();
      const { lastInsertRowid } = this.#db
        .prepare("INSERT INTO events (run_id, at, body) VALUES (?, ?, ?)")
        .run(runId, at, JSON.stringify(parsed.data));
      const saved: Event = { seq: Number(lastInsertRowid), runId, at, body: parsed.data };
      const run = applyEvent(this.getRun(runId), saved);
      this.#db
        .prepare(
          `INSERT INTO runs (id, created_seq, state) VALUES (?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET state = excluded.state`,
        )
        .run(runId, saved.seq, JSON.stringify(run));
      return saved;
    });
    this.#changes.emit("event");
    return event;
  }

  getRun(id: string): Run | undefined {
    const row = this.#db.prepare("SELECT state FROM runs WHERE id = ?").get(id);
    return row && Run.parse(JSON.parse(row.state as string));
  }

  /** Newest first. */
  listRuns(): Run[] {
    return this.#db
      .prepare("SELECT state FROM runs ORDER BY created_seq DESC")
      .all()
      .map((row) => Run.parse(JSON.parse(row.state as string)));
  }

  /** Oldest first. */
  listEvents({ after, runId, limit = -1 }: EventFilter): Event[] {
    const rows = this.#db
      .prepare(
        `SELECT seq, run_id, at, body FROM events
         WHERE seq > :after ${runId === undefined ? "" : "AND run_id = :runId"}
         ORDER BY seq LIMIT :limit`,
      )
      .all({ after, limit, ...(runId === undefined ? {} : { runId }) }) as unknown as EventRow[];
    return rows.map((row) =>
      Event.parse({ seq: row.seq, runId: row.run_id, at: row.at, body: JSON.parse(row.body) }),
    );
  }

  /** The `seq` of the newest event, or 0 when there is none yet. */
  lastEvent(): number {
    const row = this.#db.prepare("SELECT max(seq) AS seq FROM events").get();
    return Number(row?.seq ?? 0);
  }

  /** The result of a step execution, if it got as far as saving one. */
  findResult(runId: string, execution: number): StepResult | undefined {
    const body = this.#findBody(runId, "step.finished", "$.execution", execution);
    return body?.type === "step.finished" ? body.result : undefined;
  }

  findAnswer(runId: string, questionId: string): Answer | undefined {
    const body = this.#findBody(runId, "question.answered", "$.answer.questionId", questionId);
    return body?.type === "question.answered" ? body.answer : undefined;
  }

  #findBody(runId: string, type: EventBody["type"], path: string, value: string | number) {
    const row = this.#db
      .prepare(
        `SELECT body FROM events WHERE run_id = ? AND body ->> '$.type' = ? AND body ->> ? = ?
         ORDER BY seq DESC LIMIT 1`,
      )
      .get(runId, type, path, value);
    return row && EventBody.parse(JSON.parse(row.body as string));
  }

  /** Calls the listener after each saved event. Returns a function that stops this. */
  onEvent(listener: () => void): () => void {
    this.#changes.on("event", listener);
    return () => this.#changes.off("event", listener);
  }

  close(): void {
    this.#db.close();
  }
}
