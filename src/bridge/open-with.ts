import { z } from "zod";
import { parseValue } from "../contracts/index.js";

/**
 * Open and Open with for the rows of a file tree. The browser names items by their path inside
 * the tree's root and never names a program it was not offered; the backend checks both.
 */

/** At most this many selected items are opened at once. */
const OPEN_WITH_ITEM_LIMIT = 100;

/** A path inside a tree's root, `/`-separated, with no empty, `.` or `..` part. */
const treePathSchema = z
  .string()
  .min(1)
  .max(1_024)
  .refine(
    (value) =>
      !/[\0\\]/.test(value) &&
      value.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
    "Use a path inside the tree",
  );

export const openWithPathsSchema = z.array(treePathSchema).min(1).max(OPEN_WITH_ITEM_LIMIT);

/** What to open the items in: each one's default app, an offered app, or one the person picks. */
export const openWithChoiceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("default") }),
  z.strictObject({ kind: z.literal("app"), id: z.string().min(1).max(4_096) }),
  z.strictObject({
    kind: z.literal("other"),
    /**
     * The app the person already picked for these items, named by the `pick` an earlier answer
     * gave, so a confirmed request opens it without showing the system's chooser again.
     */
    pick: z.string().uuid().optional(),
  }),
]);
export type OpenWithChoice = z.infer<typeof openWithChoiceSchema>;

/** A program offered for the items: its id goes back in an `app` choice. */
const openWithAppSchema = z.strictObject({
  id: z.string().min(1).max(4_096),
  /** The system's name for it: display text only. */
  name: z.string().min(1).max(200),
});
export type OpenWithApp = z.infer<typeof openWithAppSchema>;

/** The programs that can open every item, the shared default first. */
export const openWithAppsSchema = z.strictObject({
  apps: z.array(openWithAppSchema).max(64),
  /** The id of the default app all the items share, or null when they share none. */
  defaultApp: z.string().nullable(),
  /** Whether Other… can open the items: Windows offers it for files only. */
  other: z.boolean(),
});
export type OpenWithApps = z.infer<typeof openWithAppsSchema>;

/** One item that did not open. */
const openWithFailureSchema = z.strictObject({
  path: treePathSchema,
  /** `missing`: it was moved or deleted. `failed`: the app could not start or open it. */
  reason: z.enum(["missing", "failed"]),
});
export type OpenWithFailure = z.infer<typeof openWithFailureSchema>;

export const openWithOutcomeSchema = z.strictObject({
  /** True when the person closed the system's chooser without picking an app. */
  cancelled: z.boolean(),
  /** The app the items were opened in; null for each item's own default app. */
  app: z.string().nullable(),
  failures: z.array(openWithFailureSchema).max(OPEN_WITH_ITEM_LIMIT),
  /**
   * Items that would run as programs, when the person has not confirmed that yet. Nothing was
   * opened: the browser asks, and sends the request again with `confirmed`.
   */
  runnable: z.array(treePathSchema).max(OPEN_WITH_ITEM_LIMIT),
  /** With `runnable`, after Other…: the app picked, for the confirmed request to name. */
  pick: z.string().uuid().optional(),
});
export type OpenWithOutcome = z.infer<typeof openWithOutcomeSchema>;

/** A chat File Explorer's items: the open project's root, checked again by the backend. */
const chatTargetFields = {
  projectId: z.string().uuid(),
  databaseEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  root: z.string().min(1).max(4_096),
  paths: openWithPathsSchema,
};
const chatAppsSchema = z.strictObject(chatTargetFields);
/**
 * The person confirmed that items which run as programs may run. The question guards against
 * mistakes and is not a security boundary: this flag is trusted from the page, and a page that
 * holds a session can already use the Terminal and agents.
 */
export const openWithConfirmedSchema = z.literal(true).optional();
const chatOpenSchema = z.strictObject({
  ...chatTargetFields,
  choice: openWithChoiceSchema,
  confirmed: openWithConfirmedSchema,
});
export type OpenWithAppsRequest = z.infer<typeof chatAppsSchema>;
export type OpenWithRequest = z.infer<typeof chatOpenSchema>;
export const parseOpenWithAppsRequest = (value: unknown): OpenWithAppsRequest =>
  parseValue(chatAppsSchema, value);
export const parseOpenWithRequest = (value: unknown): OpenWithRequest =>
  parseValue(chatOpenSchema, value);

/** An HTML file the viewer can show as a page. A name that starts with a dot shows source only. */
export const isHtmlPath = (path: string): boolean => /(?:^|\/)[^./][^/]*\.html?$/i.test(path);

export const htmlPreviewPathSchema = treePathSchema.refine(isHtmlPath, "Use an HTML file");
/** The host label, under `.localhost`, that serves the file and the files beside it. */
export const htmlPreviewSchema = z.strictObject({ id: z.string().regex(/^[0-9a-f]{32}$/) });
export type HtmlPreview = z.infer<typeof htmlPreviewSchema>;

const chatPreviewSchema = z.strictObject({
  projectId: chatTargetFields.projectId,
  databaseEpoch: chatTargetFields.databaseEpoch,
  root: chatTargetFields.root,
  path: htmlPreviewPathSchema,
});
export type HtmlPreviewRequest = z.infer<typeof chatPreviewSchema>;
export const parseHtmlPreviewRequest = (value: unknown): HtmlPreviewRequest =>
  parseValue(chatPreviewSchema, value);
