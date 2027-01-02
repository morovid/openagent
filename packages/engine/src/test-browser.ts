/// <reference lib="dom" />
// For the few functions here that run inside the page.
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { BrowserAction, BrowserInput, BrowserView } from "@openagent/protocol";
import type { BrowserContext, CDPSession, Dialog, ElementHandle, Page } from "playwright-core";
import { getChromium } from "./chromium.ts";
import type {
  BrowserObserver,
  BrowserPicture,
  BrowserProvider,
  BrowserRecord,
  BrowserSession,
} from "./contracts.ts";
import { endMarked } from "./leftover-processes.ts";
import { NetworkProxy, type ProxyAccess } from "./network-proxy.ts";

/*
 * Chromium without a window, controlled by Playwright. It never touches the user's pointer,
 * keyboard or own browser: clicks and typing go to the page as messages.
 *
 * All its traffic goes through the engine's proxy, with the rules of the run's project. Of the
 * servers on this computer, it reaches only those it was given.
 */

/** What the user can't do, or a script asked for in vain. The message is for them. */
export class BrowserProblem extends Error {}

const size = { width: 1280, height: 800 };
/** Sharp on a Retina screen. */
const scale = 2;
const actionMs = 10_000;
const loadMs = 30_000;
/** A page that hangs must not hold back what the user does next. */
const inputMs = 3_000;
const closeMs = 5_000;
const titleMs = 500;
const heartbeatMs = 15_000;
/** A page can write to its console without end. */
const maxRecords = 500;
const maxText = 2_000;

const profileArgument = (folder: string) => `--user-data-dir=${folder}`;

export class ChromiumProvider implements BrowserProvider {
  readonly #programs: string;
  readonly #profiles: string;
  readonly #sessions = new Set<ChromiumSession>();
  readonly #closing = new AbortController();
  #program: Promise<string> | undefined;
  #proxy: Promise<NetworkProxy> | undefined;

  constructor(home: string) {
    this.#programs = join(home, "browsers");
    this.#profiles = join(home, "browser-profiles");
  }

  async start(
    runId: string,
    sites: readonly string[],
    observer: BrowserObserver,
  ): Promise<BrowserSession> {
    const [program, proxy, { chromium }] = await Promise.all([
      this.#getProgram(),
      this.#getProxy(),
      // Loaded here only, because most engines never start a browser.
      import("playwright-core"),
    ]);
    await mkdir(this.#profiles, { recursive: true, mode: 0o700 });
    const profile = await mkdtemp(join(this.#profiles, `${runId}-`));
    const refused = new Set<string>();
    const access = proxy.open(sites, (site) => refused.add(site), { ownServers: true });
    try {
      this.#closing.signal.throwIfAborted();
      const context = await chromium.launchPersistentContext(profile, {
        executablePath: program,
        // Chromium's own sandbox needs rights that Linux often doesn't give.
        chromiumSandbox: process.platform === "darwin",
        proxy: { server: await access.listen() },
        args: [
          "--webrtc-ip-handling-policy=disable_non_proxied_udp",
          // Playwright's own way to set these leaves the live picture blurred.
          `--window-size=${size.width},${size.height}`,
          `--force-device-scale-factor=${scale}`,
        ],
        // The engine's environment can hold keys.
        env: pick(process.env, ["HOME", "PATH", "TMPDIR", "LANG"]),
        viewport: null,
        downloadsPath: join(profile, "downloads"),
        artifactsDir: join(profile, "artifacts"),
        // The engine itself closes it.
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      });
      const session = new ChromiumSession(context, access, refused, observer, async () => {
        this.#sessions.delete(session);
        access.revoke();
        await endMarked(profileArgument(profile));
        await rm(profile, { recursive: true, force: true, maxRetries: 5 });
      });
      this.#sessions.add(session);
      if (this.#closing.signal.aborted) await session.close();
      this.#closing.signal.throwIfAborted();
      return session;
    } catch (error) {
      access.revoke();
      await endMarked(profileArgument(profile));
      await rm(profile, { recursive: true, force: true, maxRetries: 5 });
      throw error;
    }
  }

  async cleanUp(): Promise<void> {
    const left = await readdir(this.#profiles).catch(() => []);
    for (const name of left) {
      const profile = join(this.#profiles, name);
      await endMarked(profileArgument(profile));
      await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  async close(): Promise<void> {
    this.#closing.abort(new Error("The engine is closing"));
    await Promise.all([...this.#sessions].map((session) => session.close()));
    await (await this.#proxy)?.close();
  }

  #getProgram(): Promise<string> {
    this.#program ??= getChromium(this.#programs, this.#closing.signal).catch((error: unknown) => {
      // The next start tries again.
      this.#program = undefined;
      throw error;
    });
    return this.#program;
  }

  #getProxy(): Promise<NetworkProxy> {
    this.#proxy ??= NetworkProxy.start();
    return this.#proxy;
  }
}

class ChromiumSession implements BrowserSession {
  readonly #context: BrowserContext;
  readonly #access: ProxyAccess;
  readonly #refused: Set<string>;
  readonly #observer: BrowserObserver;
  readonly #release: () => Promise<void>;
  /** The newest one is in front. */
  readonly #pages: Page[] = [];
  readonly #changes = new EventTarget();
  #view: BrowserView = { url: "", title: "", loading: false, ...size, takenOver: false };
  #dialog: Dialog | undefined;
  #list: ElementHandle<HTMLSelectElement> | undefined;
  #picture: { number: number; data: Uint8Array; drawn: () => void } | undefined;
  /** Counts all so far. */
  #pictures = 0;
  #viewers = 0;
  #cast: { page: Page; client: CDPSession; titles: NodeJS.Timeout } | undefined;
  #casting: Promise<void> = Promise.resolve();
  #acting: Promise<unknown> = Promise.resolve();
  #inputs: Promise<unknown> = Promise.resolve();
  #records = 0;
  #closed = false;
  #closing: Promise<void> | undefined;

  constructor(
    context: BrowserContext,
    access: ProxyAccess,
    refused: Set<string>,
    observer: BrowserObserver,
    release: () => Promise<void>,
  ) {
    this.#context = context;
    this.#access = access;
    this.#refused = refused;
    this.#observer = observer;
    this.#release = release;
    context.setDefaultTimeout(actionMs);
    context.setDefaultNavigationTimeout(loadMs);
    for (const page of context.pages()) this.#add(page);
    context.on("page", (page) => this.#add(page));
    context.on("dialog", (dialog) => void this.#ask(dialog));
    context.on("close", () => this.#end("The browser ended unexpectedly"));
    this.#observe();
  }

  /** Brings a page to the front, such as one that a link opened. */
  #add(page: Page): void {
    this.#pages.push(page);
    page.on("crash", () => this.#end("The page crashed"));
    page.on("close", () => {
      this.#pages.splice(this.#pages.indexOf(page), 1);
      if (this.#closed) return;
      if (this.#pages.length === 0) void this.#context.newPage().catch(() => {});
      else this.#show();
    });
    page.on("request", (request) => {
      if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
      if (page === this.#page) this.#update({ loading: true });
      const loaded = () => page === this.#page && this.#update({ loading: false });
      // A download or an empty answer ends without a new page.
      request.response().then((response) => response?.status() === 204 && loaded(), loaded);
    });
    page.on("framenavigated", (frame) => frame === page.mainFrame() && this.#describe(page));
    page.on("load", () => {
      if (page === this.#page) this.#update({ loading: false });
      this.#describe(page);
    });
    this.#show();
  }

  get #page(): Page {
    const page = this.#pages.at(-1);
    if (!page) throw new BrowserProblem("The browser has no open page");
    return page;
  }

  #show(): void {
    void this.#closeList().catch(() => {});
    this.#update({ loading: false });
    this.#describe(this.#page);
    this.#updateCast();
  }

  #describe(page: Page): void {
    if (page !== this.#pages.at(-1) || this.#dialog) return;
    this.#update({ url: page.url() });
    page.title().then(
      (title) => page === this.#pages.at(-1) && this.#update({ title }),
      () => {},
    );
  }

  #update(change: { [Key in keyof BrowserView]?: BrowserView[Key] | undefined }): void {
    const view = { ...this.#view, ...change } as BrowserView;
    if (isDeepStrictEqual(view, this.#view)) return;
    this.#view = view;
    this.#changes.dispatchEvent(new Event("change"));
  }

  #observe(): void {
    const context = this.#context;
    context.on("console", (message) => {
      const text = message.text();
      // The failed request itself says more.
      if (text.startsWith("Failed to load resource:")) return;
      const type = message.type();
      const level = type === "error" || type === "warning" || type === "debug" ? type : "info";
      this.#record({ type: "browser.console", level, text: shorten(text) });
    });
    context.on("weberror", (error) => {
      const text = shorten(error.error().stack || String(error.error()));
      this.#record({ type: "browser.console", level: "error", text });
    });
    context.on("requestfailed", (request) => {
      const reason = request.failure()?.errorText ?? "It failed";
      // The page itself cancelled it, for example by leaving.
      if (reason === "net::ERR_ABORTED") return;
      this.#recordFailure(request.method(), request.url(), { reason });
    });
    context.on("response", (response) => {
      const status = response.status();
      if (status < 400) return;
      const request = response.request();
      const reason = response.statusText() || "The server refused";
      this.#recordFailure(request.method(), request.url(), { status, reason });
    });
  }

  #recordFailure(method: string, url: string, details: { status?: number; reason: string }): void {
    const site = this.#refusedSite(url);
    const failure = site ? { reason: `OpenAgent doesn't allow ${site} for this project` } : details;
    this.#record({ type: "browser.request-failed", method, url: shorten(url), ...failure });
  }

  #refusedSite(url: string): string | undefined {
    const { hostname, host } = URL.parse(url) ?? {};
    return [host, hostname].find((site) => site && this.#refused.has(site));
  }

  #record(entry: BrowserRecord): void {
    this.#records += 1;
    if (this.#records < maxRecords) this.#observer.record(entry);
    if (this.#records !== maxRecords) return;
    const text = `The page reported more than ${maxRecords} things. The rest isn't saved.`;
    this.#observer.record({ type: "browser.console", level: "warning", text });
  }

  allow(site: string): void {
    this.#refused.delete(site);
    this.#access.allow(site);
  }

  async open(url: string): Promise<void> {
    await this.#attempt(() => this.#page.goto(url, { waitUntil: "load" }));
    const site = this.#refusedSite(url);
    if (site) throw new BrowserProblem(`OpenAgent doesn't allow ${site} for this project`);
  }

  act(action: Exclude<BrowserAction, { kind: "screenshot" }>): Promise<void> {
    const done = this.#acting.then(async () => {
      await this.#until(() => !this.#view.takenOver);
      await this.#perform(action);
    });
    this.#acting = done.catch(() => {});
    return done;
  }

  async #perform(action: Exclude<BrowserAction, { kind: "screenshot" }>): Promise<void> {
    if (action.kind === "open") return this.open(action.url);
    const page = this.#page;
    await this.#attempt(async () => {
      switch (action.kind) {
        case "click":
          return page.click(action.target);
        case "double-click":
          return page.dblclick(action.target);
        case "fill":
          return page.fill(action.target, action.text);
        case "press":
          return page.keyboard.press(action.key);
        case "wait-for":
          return page.waitForSelector(action.target);
        case "back":
          return page.goBack();
        case "forward":
          return page.goForward();
        case "reload":
          return page.reload();
      }
    });
  }

  /** Playwright's first line says what went wrong. The rest is its log. */
  async #attempt(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (this.#closed) throw new BrowserProblem("The browser was closed");
      const [problem = ""] = (error as Error).message.split("\n");
      throw new BrowserProblem(problem);
    }
  }

  input(inputs: BrowserInput[]): Promise<void> {
    if (!this.#view.takenOver) throw new BrowserProblem("Take over the browser first");
    // The page may wait for this one, so it can't wait behind the others.
    for (const input of inputs) if (input.kind === "dialog") void this.#answer(input);
    const done = this.#inputs.then(async () => {
      for (const input of inputs) {
        if (input.kind === "dialog" || !this.#view.takenOver) continue;
        let sent = false;
        const settled = () => {
          sent = true;
          this.#changes.dispatchEvent(new Event("change"));
        };
        this.#send(input).then(settled, settled);
        // A click that opens a dialog only ends when the dialog does.
        await this.#until(() => sent || this.#dialog !== undefined, inputMs);
      }
    });
    this.#inputs = done;
    return done;
  }

  async #send(input: Exclude<BrowserInput, { kind: "dialog" }>): Promise<unknown> {
    const page = this.#page;
    const { mouse, keyboard } = page;
    switch (input.kind) {
      case "move":
        return mouse.move(input.x, input.y);
      case "down":
      case "up": {
        await mouse.move(input.x, input.y);
        if (input.kind === "down") {
          await this.#closeList();
          if (input.button === "left" && (await this.#openList(input.x, input.y))) return;
        } else if (this.#list) return;
        for (const key of input.modifiers) await keyboard.down(key);
        await mouse[input.kind]({ button: input.button, clickCount: input.clicks });
        for (const key of input.modifiers) await keyboard.up(key);
        return;
      }
      case "scroll":
        await mouse.move(input.x, input.y);
        return mouse.wheel(input.byX, input.byY);
      case "text":
        return keyboard.type(input.text);
      case "key":
        return keyboard.press([...input.modifiers, input.key].join("+"));
      case "choose": {
        const list = this.#list;
        if (input.index !== undefined) await list?.selectOption({ index: input.index });
        return this.#closeList();
      }
      case "back":
        return page.goBack();
      case "forward":
        return page.goForward();
      case "reload":
        return page.reload();
    }
  }

  /** Shows a drop-down list's options to the user, if there is one at this place. */
  async #openList(x: number, y: number): Promise<boolean> {
    const found = await this.#page.evaluateHandle(
      ([x, y]) => {
        const list = document.elementFromPoint(x, y)?.closest("select");
        return list && !list.disabled && !list.multiple && list.size < 2 ? list : null;
      },
      [x, y] as const,
    );
    const list = found.asElement();
    if (!list) return false;
    const choices = await list.evaluate((list) => {
      list.focus();
      const { x, y, width, height } = list.getBoundingClientRect();
      const options = [...list.options].map((option) => ({
        label: option.label,
        enabled: !option.disabled && !option.closest("optgroup")?.disabled,
      }));
      const selected = list.selectedIndex < 0 ? {} : { selected: list.selectedIndex };
      return { x, y, width, height, options, ...selected };
    });
    this.#list = list;
    this.#update({ choices });
    return true;
  }

  async #closeList(): Promise<void> {
    const list = this.#list;
    this.#list = undefined;
    this.#update({ choices: undefined });
    await list?.dispose();
  }

  takeOver(takenOver: boolean): void {
    this.#update({ takenOver });
    if (!takenOver) void this.#closeList().catch(() => {});
    // Nobody is left to answer it.
    if (!takenOver) void this.#answer({ accept: true });
  }

  /** The user answers dialogs while in control. Otherwise they are accepted, so scripts go on. */
  async #ask(dialog: Dialog): Promise<void> {
    const kind = dialog.type();
    if (kind === "beforeunload" || !this.#view.takenOver) {
      if (kind !== "beforeunload") {
        const text = shorten(`Accepted the page's message: ${dialog.message()}`);
        this.#record({ type: "browser.console", level: "info", text });
      }
      await dialog.accept(dialog.defaultValue()).catch(() => {});
      return;
    }
    this.#dialog = dialog;
    this.#update({
      dialog: {
        kind: kind === "confirm" || kind === "prompt" ? kind : "alert",
        message: dialog.message(),
        ...(kind === "prompt" ? { defaultText: dialog.defaultValue() } : {}),
      },
    });
  }

  async #answer({ accept, text }: { accept: boolean; text?: string | undefined }): Promise<void> {
    const dialog = this.#dialog;
    if (!dialog) return;
    this.#dialog = undefined;
    this.#update({ dialog: undefined });
    const answered = accept ? dialog.accept(text ?? dialog.defaultValue()) : dialog.dismiss();
    await answered.catch(() => {});
  }

  view(): BrowserView {
    return this.#view;
  }

  /** Resolves when the condition holds, the time is up or the browser closes. */
  async #until(condition: () => boolean, timeoutMs?: number): Promise<void> {
    if (condition() || this.#closed) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    const check = () => {
      if (condition() || this.#closed) resolve();
    };
    const timer = timeoutMs === undefined ? undefined : setTimeout(resolve, timeoutMs);
    this.#changes.addEventListener("change", check);
    await promise;
    this.#changes.removeEventListener("change", check);
    clearTimeout(timer);
  }

  async *watch(signal: AbortSignal): AsyncGenerator<BrowserPicture> {
    const notify = () => this.#changes.dispatchEvent(new Event("change"));
    signal.addEventListener("abort", notify);
    this.#viewers += 1;
    this.#updateCast();
    let view: BrowserView | undefined;
    let seen = 0;
    try {
      while (true) {
        const isNew = () => view !== this.#view || (this.#picture?.number ?? seen) > seen;
        // Also sends a sign of life when nothing changes.
        await this.#until(() => signal.aborted || isNew(), heartbeatMs);
        if (signal.aborted || this.#closed) return;
        view = this.#view;
        const picture = this.#picture;
        if (picture && picture.number > seen) {
          seen = picture.number;
          yield { view, picture: picture.data };
          // Chromium only draws as fast as the fastest viewer takes the pictures.
          picture.drawn();
        } else {
          yield { view };
        }
      }
    } finally {
      signal.removeEventListener("abort", notify);
      this.#picture?.drawn();
      this.#viewers -= 1;
      this.#updateCast();
      // Otherwise scripts would wait for someone who left.
      if (this.#viewers === 0 && this.#view.takenOver) this.takeOver(false);
    }
  }

  /** Draws the page in front while someone watches. */
  #updateCast(): void {
    this.#casting = this.#casting
      .then(async () => {
        const page = this.#viewers > 0 && !this.#closed ? this.#pages.at(-1) : undefined;
        if (page === this.#cast?.page) return;
        clearInterval(this.#cast?.titles);
        await this.#cast?.client.detach().catch(() => {});
        this.#cast = undefined;
        if (!page) {
          this.#picture = undefined;
          return;
        }
        const client = await this.#context.newCDPSession(page);
        // Nothing tells when a script changes the title.
        this.#cast = { page, client, titles: setInterval(() => this.#describe(page), titleMs) };
        client.on("Page.screencastFrame", ({ data, sessionId }) => {
          this.#pictures += 1;
          this.#picture = {
            number: this.#pictures,
            data: Buffer.from(data, "base64"),
            drawn: () => {
              client.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
            },
          };
          this.#changes.dispatchEvent(new Event("change"));
        });
        await client.send("Page.startScreencast", {
          format: "jpeg",
          quality: 80,
          maxWidth: size.width * scale,
          maxHeight: size.height * scale,
        });
      })
      // The page closed in the meantime. Another one is on its way.
      .catch(() => {
        clearInterval(this.#cast?.titles);
        this.#cast = undefined;
      });
  }

  async screenshot(): Promise<Uint8Array> {
    if (this.#dialog) throw new BrowserProblem("Answer the page's message first");
    return this.#page.screenshot({ timeout: actionMs });
  }

  /** It ended by itself. */
  #end(reason: string): void {
    if (this.#closed) return;
    void this.close();
    this.#observer.ended(reason);
  }

  close(): Promise<void> {
    this.#closed = true;
    this.#closing ??= (async () => {
      // Ends the watching and waiting.
      this.#changes.dispatchEvent(new Event("change"));
      const abort = new AbortController();
      const late = delay(closeMs, undefined, { signal: abort.signal }).catch(() => {});
      await Promise.race([this.#context.close().catch(() => {}), late]);
      abort.abort();
      await this.#release();
    })();
    return this.#closing;
  }
}

const shorten = (text: string) => (text.length > maxText ? `${text.slice(0, maxText)}…` : text);

function pick(from: NodeJS.ProcessEnv, names: string[]): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => (from[name] === undefined ? [] : [[name, from[name]]])),
  );
}
