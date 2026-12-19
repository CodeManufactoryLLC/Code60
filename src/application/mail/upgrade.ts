import { dirname, join } from "node:path";
import { z } from "zod";
import { isOwnerAddress, type MailRouteId, type OwnerAddress } from "../../bridge/index.js";
import {
  code60Paths,
  diagnosticMessage,
  privateDirectory,
  readPrivateJson,
  writePrivateJson,
} from "../../platform/index.js";
import type { ChatMail, ChatSession } from "../conversation-coordinator.js";
import { chatMailAddresses } from "../mailbox-chat-receiver.js";
import { type MailRecord, MailRefusedError } from "../mailbox-store.js";

/**
 * The one-time upgrade of work an older Code60 saved as waiting (REQ-4.2). Before the mailbox, an
 * accepted plan and queued review feedback were sent straight into a chat, so a restart failed or
 * paused them. On the first load of each plan or review store under this version, every such item
 * is posted to its chat's lasting mailbox once, under the deterministic sender key
 * `migrated:<route>:<recordId>`: a second post while the first is open gives that message back,
 * and the store is recorded as upgraded in `mail-upgrade.json` (format
 * {@link MAIL_UPGRADE_FORMAT}), so a later start posts nothing new. After that each route follows
 * the message by either key, as it does its own posts.
 *
 * Schedule runs need no upgrade here: the scheduler keeps undelivered runs in its own store across
 * a restart, and the `schedule.run` route (`ConversationCoordinator.postSchedules`) posts what it
 * holds at the first pass after a start and finds a delivered message by its key. A second poster
 * here would use another key, so the store could not tell the two apart and both could be sent.
 */

/** Format of `mail-upgrade.json` (`mail-upgrade` in the version registry). */
export const MAIL_UPGRADE_FORMAT = 1;

const MAX_BYTES = 1024 * 1024;
/** Upgraded stores remembered, at most; the oldest are forgotten first. */
const MAX_STORES = 5_000;

const upgradeSchema = z.object({
  format: z.literal(MAIL_UPGRADE_FORMAT),
  stores: z.record(z.string().min(1).max(4096), z.string()),
});
type UpgradeFile = z.infer<typeof upgradeSchema>;

/** The sender key of an item the upgrade posted. */
export const migratedKey = (route: MailRouteId, recordId: string) =>
  `migrated:${route}:${recordId}`;

/** Where the upgrade record lives: beside the mailbox it posted to. */
export function mailUpgradePath(env: Readonly<Record<string, string | undefined>>): string {
  return join(dirname(code60Paths(env).mailbox), "mail-upgrade.json");
}

/**
 * The record of which stores were upgraded. A file a newer Code60 wrote, or one that cannot be
 * read, is left as it is and no store is upgraded (VER-4.2.1): the routes still post what waits
 * under their own keys, so nothing is lost, only not marked as migrated.
 */
export class MailUpgrade {
  private state: Promise<{ file: UpgradeFile; previous: UpgradeFile | undefined } | undefined>;
  private writes: Promise<unknown> = Promise.resolve();

  /** `path` undefined keeps the record in memory, for tests. */
  constructor(private readonly path: string | undefined) {
    this.state = this.read();
  }

  private async read(): Promise<
    { file: UpgradeFile; previous: UpgradeFile | undefined } | undefined
  > {
    const empty: { file: UpgradeFile; previous: undefined } = {
      file: { format: MAIL_UPGRADE_FORMAT, stores: {} },
      previous: undefined,
    };
    if (!this.path) return empty;
    let raw: unknown;
    try {
      raw = await readPrivateJson(this.path, MAX_BYTES);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return empty;
      process.emitWarning(`Could not read the mail upgrade record: ${diagnosticMessage(cause)}`, {
        code: "CODE60_MAILBOX",
      });
      return undefined;
    }
    const format = (raw as { format?: unknown } | null)?.format;
    if (typeof format === "number" && format > MAIL_UPGRADE_FORMAT) {
      process.emitWarning(
        `The mail upgrade record was saved by a newer version of Code60 (format ${format}, this version reads ${MAIL_UPGRADE_FORMAT}); update Code60. It was not changed.`,
        { code: "CODE60_MAILBOX" },
      );
      return undefined;
    }
    const parsed = upgradeSchema.safeParse(raw);
    if (!parsed.success) {
      process.emitWarning("The mail upgrade record is not valid; it was left as it is.", {
        code: "CODE60_MAILBOX",
      });
      return undefined;
    }
    return { file: parsed.data, previous: structuredClone(parsed.data) };
  }

  /** True when the store was upgraded already, or the record cannot be used. */
  async done(store: string): Promise<boolean> {
    const state = await this.state;
    return !state || Object.hasOwn(state.file.stores, store);
  }

  /** Records the store as upgraded; a failed write only means it is looked at once more. */
  record(store: string, at = new Date()): Promise<void> {
    const write = this.writes.then(async () => {
      const state = await this.state;
      if (!state || Object.hasOwn(state.file.stores, store)) return;
      state.file.stores[store] = at.toISOString();
      const names = Object.keys(state.file.stores);
      for (const name of names.slice(0, Math.max(0, names.length - MAX_STORES)))
        delete state.file.stores[name];
      if (!this.path) return;
      try {
        await privateDirectory(dirname(this.path));
        await writePrivateJson(this.path, state.file, state.previous, MAX_BYTES);
        state.previous = structuredClone(state.file);
      } catch (cause) {
        delete state.file.stores[store];
        process.emitWarning(`Could not save the mail upgrade record: ${diagnosticMessage(cause)}`, {
          code: "CODE60_MAILBOX",
        });
      }
    });
    this.writes = write.catch(() => {});
    return write;
  }
}

/** The mail a route reads from a project chat's mailboxes. */
export type RouteMail = Pick<ChatMail, "post" | "list" | "settle">;

/** The address a project chat's own mail goes to: its spec for a Work Owner, else its run. */
export function chatOwnerAddress(session: Pick<ChatSession, "spec" | "run">) {
  return chatMailAddresses(session).find(isOwnerAddress) as OwnerAddress | undefined;
}

/**
 * The newest message Code60 posted to the chat under any of the keys (or any key starting with one
 * of the prefixes), wherever it stands.
 */
export function routeRow(
  mail: RouteMail,
  session: Pick<ChatSession, "spec" | "run">,
  keys: readonly string[],
  prefixes: readonly string[] = [],
): MailRecord | undefined {
  const matches = (key: string) =>
    keys.includes(key) || prefixes.some((prefix) => key.startsWith(prefix));
  let found: MailRecord | undefined;
  for (const address of chatMailAddresses(session))
    if (isOwnerAddress(address))
      for (const row of mail.list(address))
        if (row.from === "code60" && row.key && matches(row.key))
          if (!found || row.seq > found.seq) found = row;
  return found;
}

/**
 * Names the task a mail turn runs under, as the direct send of a plan or feedback did, so the
 * agent can dispatch workers for it in that turn. The mailbox takes a batch into a turn and tells
 * the host before it sends; the send itself waits for the lifecycle lock, which the route's pass
 * holds first, so the task is set while the batch is being sent and before the turn reads it.
 * Worker results in the same batch keep their own task.
 */
export function turnTask(
  session: Pick<ChatSession, "tasks" | "mailTask" | "updatesDelivering">,
  matches: (task: ChatSession["tasks"][number]) => boolean,
): void {
  if (!session.updatesDelivering || session.mailTask !== undefined) return;
  session.mailTask = session.tasks.find(matches)?.id;
}

/** Code60's messages still waiting for the chat whose key starts with one of the prefixes. */
export function waitingRows(
  mail: RouteMail,
  session: Pick<ChatSession, "spec" | "run">,
  prefixes: readonly string[],
): MailRecord[] {
  return chatMailAddresses(session)
    .filter(isOwnerAddress)
    .flatMap((address) => mail.list(address, ["waiting"]))
    .filter(
      (row) =>
        row.from === "code60" && prefixes.some((prefix) => row.key?.startsWith(prefix) === true),
    );
}

/**
 * Whether the mailbox refused a post for a reason that will not change on a later pass: the text
 * is too large, or the chat has no mailbox. A mailbox that is not started, is off or is full is
 * tried again.
 */
export function refusedForGood(cause: unknown): boolean {
  return (
    cause instanceof MailRefusedError &&
    (cause.reason === "too-large" || cause.reason === "unknown-address")
  );
}
