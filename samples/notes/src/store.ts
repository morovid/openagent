import pg from "pg";

export interface Note {
  id: number;
  text: string;
}

export interface NoteStore {
  /** Oldest first. */
  list(): Promise<Note[]>;
  add(text: string): Promise<Note>;
  /** Returns false when there is no such note. */
  remove(id: number): Promise<boolean>;
  close(): Promise<void>;
}

export function memoryStore(): NoteStore {
  const notes = new Map<number, Note>();
  let nextId = 1;
  return {
    async list() {
      return [...notes.values()];
    },
    async add(text) {
      const note = { id: nextId++, text };
      notes.set(note.id, note);
      return note;
    },
    async remove(id) {
      return notes.delete(id);
    },
    async close() {},
  };
}

export async function postgresStore(connectionString: string): Promise<NoteStore> {
  const pool = new pg.Pool({ connectionString });
  try {
    await pool.query(
      "CREATE TABLE IF NOT EXISTS notes (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, text text NOT NULL)",
    );
  } catch (error) {
    await pool.end();
    throw error;
  }
  return {
    async list() {
      return (await pool.query<Note>("SELECT id, text FROM notes ORDER BY id")).rows;
    },
    async add(text) {
      const result = await pool.query<Note>(
        "INSERT INTO notes (text) VALUES ($1) RETURNING id, text",
        [text],
      );
      return result.rows[0] as Note;
    },
    async remove(id) {
      return (await pool.query("DELETE FROM notes WHERE id = $1", [id])).rowCount === 1;
    },
    async close() {
      await pool.end();
    },
  };
}
