import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { memoryStore, type NoteStore, postgresStore } from "../src/store.ts";

const databaseUrl = process.env.TEST_DATABASE_URL;

const stores: [name: string, open: () => Promise<NoteStore>, skip: boolean][] = [
  ["memory", async () => memoryStore(), false],
  ["Postgres", () => postgresStore(databaseUrl as string), !databaseUrl],
];

for (const [name, open, skip] of stores) {
  describe(`${name} store`, { skip: skip && "TEST_DATABASE_URL is not set" }, () => {
    let store: NoteStore;

    beforeEach(async () => {
      store = await open();
      for (const note of await store.list()) await store.remove(note.id);
    });
    afterEach(() => store.close());

    test("lists notes in the order they were added", async () => {
      const first = await store.add("first");
      const second = await store.add("second");
      assert.deepEqual(await store.list(), [first, second]);
      assert.equal(second.text, "second");
    });

    test("removes only the given note", async () => {
      const first = await store.add("first");
      const second = await store.add("second");
      assert.equal(await store.remove(first.id), true);
      assert.equal(await store.remove(first.id), false);
      assert.deepEqual(await store.list(), [second]);
    });
  });
}
