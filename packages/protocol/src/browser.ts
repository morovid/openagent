import { z } from "zod";

/*
 * The test browser of a run. It has no window. Clients see a live picture of it, and can take over
 * to use it by hand.
 */

/** Body of `POST /runs/:id/browser`. Starts the browser if the run has none. */
export const OpenPage = z.object({
  url: z.url({ protocol: /^https?$/, error: "Write an address as http://localhost:3000" }),
});
export type OpenPage = z.infer<typeof OpenPage>;

/** Finds an element in Playwright's way, such as `#text` or `role=button[name="Add"]`. */
const target = z.string().min(1);

/** One thing a script or an agent does in the page. */
export const BrowserAction = z.discriminatedUnion("kind", [
  /** Only reaches sites that the browser may already use. */
  z.object({ kind: z.literal("open"), url: OpenPage.shape.url }),
  z.object({ kind: z.literal("click"), target }),
  z.object({ kind: z.literal("double-click"), target }),
  z.object({ kind: z.literal("fill"), target, text: z.string() }),
  /** Such as `Enter` or `Control+a`, in the focused element. */
  z.object({ kind: z.literal("press"), key: z.string().min(1) }),
  /** Waits until the element is visible. */
  z.object({ kind: z.literal("wait-for"), target }),
  z.object({ kind: z.literal("back") }),
  z.object({ kind: z.literal("forward") }),
  z.object({ kind: z.literal("reload") }),
  /** Saves a screenshot with the run. */
  z.object({ kind: z.literal("screenshot") }),
]);
export type BrowserAction = z.infer<typeof BrowserAction>;

const count = z.int().nonnegative();
export const ModifierKey = z.enum(["Alt", "Control", "Meta", "Shift"]);
export type ModifierKey = z.infer<typeof ModifierKey>;
export const PointerButton = z.enum(["left", "right", "middle"]);
export type PointerButton = z.infer<typeof PointerButton>;

const position = { x: z.number(), y: z.number() };
const press = {
  ...position,
  button: PointerButton,
  /** 2 for the second click of a double click. */
  clicks: z.int().positive(),
  modifiers: z.array(ModifierKey),
};

/** What the user does by hand after taking over. Positions are in the units of the view's size. */
export const BrowserInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), ...position }),
  z.object({ kind: z.literal("down"), ...press }),
  z.object({ kind: z.literal("up"), ...press }),
  z.object({ kind: z.literal("scroll"), ...position, byX: z.number(), byY: z.number() }),
  z.object({ kind: z.literal("text"), text: z.string().min(1) }),
  /** A key that isn't text, such as `Enter`, or a shortcut. */
  z.object({ kind: z.literal("key"), key: z.string().min(1), modifiers: z.array(ModifierKey) }),
  z.object({ kind: z.literal("back") }),
  z.object({ kind: z.literal("forward") }),
  z.object({ kind: z.literal("reload") }),
  /** Answers the open dialog. */
  z.object({ kind: z.literal("dialog"), accept: z.boolean(), text: z.string().optional() }),
  /** Picks from the open list by position. Without one, the list just closes. */
  z.object({ kind: z.literal("choose"), index: count.optional() }),
]);
export type BrowserInput = z.infer<typeof BrowserInput>;

/** Body of `POST /runs/:id/browser/input`. They happen in the given order. */
export const BrowserInputs = z.object({ inputs: z.array(BrowserInput) });
export type BrowserInputs = z.infer<typeof BrowserInputs>;

/** Body of `POST /runs/:id/browser/control`. Scripts and agents wait while the user is in control. */
export const BrowserControl = z.object({ takenOver: z.boolean() });
export type BrowserControl = z.infer<typeof BrowserControl>;

/** A message of the page that waits for an answer. Only shown while the user is in control. */
export const BrowserDialog = z.object({
  kind: z.enum(["alert", "confirm", "prompt"]),
  message: z.string(),
  defaultText: z.string().optional(),
});
export type BrowserDialog = z.infer<typeof BrowserDialog>;

/**
 * The options of a drop-down list that the user clicked. They aren't in the picture, because browsers
 * show them in a window of their own.
 */
export const BrowserChoices = z.object({
  /** Where the list is in the page. */
  ...position,
  width: z.number(),
  height: z.number(),
  options: z.array(z.object({ label: z.string(), enabled: z.boolean() })),
  selected: count.optional(),
});
export type BrowserChoices = z.infer<typeof BrowserChoices>;

/**
 * What the browser shows. `GET /runs/:id/browser/live` sends it whenever it changes, each time as
 * two lengths (4 bytes each, big-endian), this as JSON, and a JPEG. Without a new picture, the
 * second length is 0.
 */
export const BrowserView = z.object({
  url: z.string(),
  title: z.string(),
  loading: z.boolean(),
  width: z.int().positive(),
  height: z.int().positive(),
  takenOver: z.boolean(),
  dialog: BrowserDialog.optional(),
  choices: BrowserChoices.optional(),
});
export type BrowserView = z.infer<typeof BrowserView>;
