import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserAction, BrowserInput, BrowserView, EventBody } from "@openagent/protocol";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  closeBrowser,
  controlBrowser,
  createRun,
  fetchRun,
  openBrowser,
  sendAction,
  sendInput,
  stopRun,
  watchBrowser,
} from "../src/client.ts";
import { type RunningEngine, startEngine } from "../src/engine.ts";
import { startSite } from "./test-site.ts";

let home: string;
let engine: RunningEngine;
let site: { url: string; server: Server };
let run: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "openagent-"));
  [engine, site] = await Promise.all([startEngine(home), startSite()]);
  ({ id: run } = await createRun(engine.connection, { project: home, request: "Try it" }));
});

afterEach(async () => {
  await engine.stop();
  site.server.close();
  site.server.closeAllConnections();
  expect(processes()).toEqual([]);
  await rm(home, { recursive: true, force: true });
});

/** Browser processes that belong to this test's engine. */
function processes(): string[] {
  const all = execFileSync("ps", ["axww", "-o", "args="], { maxBuffer: 1e8, encoding: "utf8" });
  return all.split("\n").filter((line) => line.includes(`--user-data-dir=${home}`));
}

const open = (path: string) => openBrowser(engine.connection, run, `${site.url}${path}`);
const act = (action: BrowserAction) => sendAction(engine.connection, run, action);
const input = (...inputs: BrowserInput[]) => sendInput(engine.connection, run, inputs);
const control = (takenOver: boolean) => controlBrowser(engine.connection, run, takenOver);

function saved<T extends EventBody["type"]>(type: T): Extract<EventBody, { type: T }>[] {
  return engine.store
    .listEvents({ after: 0, runId: run })
    .map(({ body }) => body)
    .filter((body): body is Extract<EventBody, { type: T }> => body.type === type);
}

/** Watches until the picture or what it says fits. */
async function see(
  fits: (title: string, picture: Uint8Array | undefined) => boolean,
  during: () => Promise<unknown> = async () => {},
) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error("It never came")), 15_000);
  let started: Promise<unknown> | undefined;
  try {
    for await (const { view, picture } of watchBrowser(engine.connection, run, abort.signal)) {
      started ??= during();
      if (fits(view.title, picture)) {
        await started;
        return view;
      }
    }
    throw new Error("The picture ended");
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

test("a script uses a page while someone watches, and a screenshot is saved", async () => {
  await open("/");
  const pictures: Uint8Array[] = [];
  await see(
    (_title, picture) => {
      if (picture) pictures.push(picture);
      return pictures.length >= 3;
    },
    async () => {
      await act({ kind: "fill", target: "#text", text: "Ada" });
      await act({ kind: "click", target: 'role=button[name="Greet"]' });
      await act({ kind: "wait-for", target: "text=Hello Ada" });
    },
  );
  // JPEG images, and not the same one again.
  for (const picture of pictures) expect([...picture.subarray(0, 2)]).toEqual([0xff, 0xd8]);
  expect(Buffer.from(pictures[0] ?? [])).not.toEqual(Buffer.from(pictures.at(-1) ?? []));

  await act({ kind: "screenshot" });
  const [screenshot] = saved("browser.screenshot");
  const response = await fetch(
    `${engine.connection.url}/runs/${run}/screenshots/${screenshot?.name}`,
    { headers: { authorization: `Bearer ${engine.connection.token}` } },
  );
  const image = Buffer.from(await response.arrayBuffer());
  expect(image.subarray(1, 4).toString()).toBe("PNG");
  expect(image.readUInt32BE(16)).toBe(2560);
  const folder = join(home, "runs", run, "screenshots");
  expect(await readFile(join(folder, screenshot?.name ?? ""))).toEqual(image);
});

test("says what went wrong with an action", async () => {
  await expect(act({ kind: "reload" })).rejects.toThrow("The run has no open browser");
  await open("/");
  await expect(act({ kind: "click", target: "#nothing >>" })).rejects.toThrow("selector");
  await expect(openBrowser(engine.connection, run, "file:///etc/passwd")).rejects.toThrow(
    "Write an address as http://localhost:3000",
  );
});

const click = (x: number, clicks = 1, ...modifiers: "Shift"[]): BrowserInput[] =>
  (["down", "up"] as const).map((kind) => {
    return { kind, x, y: 50, button: "left", clicks, modifiers };
  });

/** Keeps watching, and gives what the browser shows now. */
function keepWatching() {
  const abort = new AbortController();
  let view: BrowserView | undefined;
  const ended = (async () => {
    for await (const shown of watchBrowser(engine.connection, run, abort.signal)) view = shown.view;
  })().catch(() => {});
  return {
    title: () => view?.title,
    view: () => view,
    ended,
    leave: async () => {
      abort.abort();
      await ended;
    },
  };
}

test("the user takes over with pointer, wheel and keyboard, while scripts wait", async () => {
  await open("/hands");
  await expect(input({ kind: "text", text: "x" })).rejects.toThrow("Take over the browser first");
  const viewer = keepWatching();
  await expect.poll(viewer.title).toBe("Hands");
  await control(true);
  let scripted = false;
  const script = act({ kind: "fill", target: "#text", text: "script" }).then(() => {
    scripted = true;
  });
  script.catch(() => {});

  await input(...click(50, 1, "Shift"), ...click(50, 2, "Shift"));
  await expect.poll(viewer.title).toBe("twice with Shift");
  await input(
    { kind: "text", text: "Příliš žluťoučký!" },
    { kind: "key", key: "Backspace", modifiers: [] },
    { kind: "key", key: "Enter", modifiers: [] },
  );
  await expect.poll(viewer.title).toBe("Příliš žluťoučký");
  await input({ kind: "scroll", x: 600, y: 400, byX: 0, byY: 300 });
  await expect.poll(viewer.title).toBe("scrolled");

  expect(scripted).toBe(false);
  await viewer.leave();
  // Leaving hands it back.
  await script;
  await act({ kind: "press", key: "Enter" });
  const after = keepWatching();
  await expect.poll(after.title).toBe("script");
  await after.leave();
});

test("dialogs are the user's to answer, and don't stop a script", async () => {
  await open("/dialogs");
  const viewer = keepWatching();
  await act({ kind: "click", target: "#ask" });
  await expect.poll(viewer.title).toBe("true");
  expect(saved("browser.console").at(-1)?.text).toBe("Accepted the page's message: Delete it?");

  await control(true);
  await input(...click(50));
  await expect
    .poll(viewer.view)
    .toMatchObject({ dialog: { kind: "confirm", message: "Delete it?" } });
  await input({ kind: "dialog", accept: false });
  await expect.poll(viewer.title).toBe("false");
  await input(...click(250));
  await expect.poll(viewer.view).toMatchObject({ dialog: { kind: "prompt", defaultText: "Ada" } });
  await input({ kind: "dialog", accept: true, text: "Grace" });
  await expect.poll(viewer.title).toBe("Grace");
  expect(viewer.view()).not.toHaveProperty("dialog");
  await viewer.leave();
});

test("the user picks from a list", async () => {
  await open("/list");
  const viewer = keepWatching();
  await expect.poll(viewer.title).toBe("List");
  await control(true);
  await input(...click(50));
  await expect
    .poll(() => viewer.view()?.choices)
    .toMatchObject({
      width: 200,
      height: 100,
      selected: 0,
      options: [
        { label: "One", enabled: true },
        { label: "Two", enabled: false },
        { label: "Three", enabled: true },
      ],
    });
  await input({ kind: "choose", index: 2 });
  await expect.poll(viewer.title).toBe("Three");
  expect(viewer.view()).not.toHaveProperty("choices");
  await viewer.leave();
});

test("follows a link to a new page and back", async () => {
  await open("/");
  const viewer = keepWatching();
  await act({ kind: "click", target: "text=New page" });
  await expect.poll(viewer.title).toBe("Second");
  await act({ kind: "click", target: "text=Close" });
  await expect.poll(viewer.title).toBe("Start");
  await act({ kind: "click", target: "text=Second" });
  await expect.poll(viewer.title).toBe("Second");
  await act({ kind: "back" });
  await expect.poll(viewer.title).toBe("Start");
  await viewer.leave();
});

test("saves what goes wrong in the page", async () => {
  await open("/messages");
  await expect.poll(() => saved("browser.console").length).toBe(4);
  await expect.poll(() => saved("browser.request-failed").length).toBe(2);
  expect(saved("browser.console")).toEqual([
    { type: "browser.console", level: "info", text: "first 1" },
    { type: "browser.console", level: "error", text: "broken" },
    { type: "browser.console", level: "error", text: expect.stringContaining("unhandled") },
    { type: "browser.console", level: "error", text: expect.stringContaining("example.com") },
  ]);
  const failures = saved("browser.request-failed");
  expect(failures.find(({ url }) => url === `${site.url}/missing`)).toMatchObject({
    method: "GET",
    status: 404,
    reason: "Not Found",
  });
  expect(failures.find(({ url }) => url === "http://example.com/")?.reason).toBe(
    "OpenAgent doesn't allow example.com for this project",
  );
});

test("a page can't fill the run's history", async () => {
  await open("/endless");
  await expect.poll(() => saved("browser.console").at(-1)?.text).toContain("isn't saved");
  expect(saved("browser.console")).toHaveLength(500);
});

test("pages reach only this site on the computer", async () => {
  const other = await startSite();
  try {
    await open("/");
    await expect(act({ kind: "open", url: other.url })).rejects.toThrow("doesn't allow localhost:");
    await openBrowser(engine.connection, run, other.url);
    await act({ kind: "open", url: other.url.replace("localhost", "127.0.0.1") });
  } finally {
    other.server.closeAllConnections();
    other.server.close();
  }
});

test("each run has its own browser, which starts clean and ends with the run", async () => {
  const { id: second } = await createRun(engine.connection, { project: home, request: "Other" });
  await Promise.all([
    open("/visits"),
    openBrowser(engine.connection, second, `${site.url}/visits`),
  ]);
  await act({ kind: "reload" });
  await act({ kind: "wait-for", target: "text=Visits: 2" });
  await sendAction(engine.connection, second, { kind: "wait-for", target: "text=Visits: 1" });
  expect((await fetchRun(engine.connection, run)).browser).toEqual({ url: `${site.url}/visits` });

  await closeBrowser(engine.connection, run);
  expect(await fetchRun(engine.connection, run)).not.toHaveProperty("browser");
  await open("/visits");
  await act({ kind: "wait-for", target: "text=Visits: 1" });

  const viewer = keepWatching();
  await expect.poll(viewer.title).toBe("Visits");
  await Promise.all([run, second].map((id) => stopRun(engine.connection, id)));
  await viewer.ended;
  expect(processes()).toEqual([]);
  expect(await readdir(join(home, "browser-profiles"))).toEqual([]);
  expect(saved("browser.closed")).toHaveLength(2);
  await expect(open("/")).rejects.toThrow("The run has ended");
});

test("a browser that crashes says so, and the next one works", async () => {
  await open("/");
  const main = execFileSync("pgrep", ["-f", `^[^ ]*headless.*--user-data-dir=${home}`], {
    encoding: "utf8",
  });
  for (const pid of main.trim().split("\n")) {
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {
      // It ended with the one before.
    }
  }
  await expect.poll(() => saved("browser.closed")[0]?.reason).toBeDefined();
  expect(await fetchRun(engine.connection, run)).not.toHaveProperty("browser");
  await open("/");
  await act({ kind: "click", target: "text=Greet" });
});
