import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute } from "node:path";
import type { ConfirmationId, ConfirmOutcome, ProjectConfirmContext } from "../bridge/index.js";
import {
  type ChooserRequest,
  confirmationPresentation,
  GATEWAY_LIMITS,
  type Interaction,
  type InteractionAnswer,
  type PickKind,
} from "../bridge/index.js";
import { code60Paths } from "../platform/index.js";
import { HostChooser } from "./chooser.js";

export interface PickResult {
  path: string;
  disableAutoApprove: boolean;
  acknowledgeWarning: boolean;
}

export interface ConfirmProjectResult {
  accepted: boolean;
  disableAutoApprove: boolean;
  acknowledgeWarning: boolean;
}

export interface InteractionsOptions {
  env?: Readonly<NodeJS.ProcessEnv>;
  openProjectPaths?: () => readonly string[];
  autoApproveEnabled?: () => boolean;
}

type PendingResult = string | boolean | PickResult | ConfirmProjectResult | null;

type Pending = {
  /** The page that may answer; absent while a decision waits for the page it was handed to. */
  owner: string | undefined;
  /** The browser session a handed-off decision waits for. */
  heir?: string;
  interaction: Interaction;
  chooser?: HostChooser;
  richResult?: boolean;
  createdAt: number;
  resolve(value: PendingResult): void;
  timer: ReturnType<typeof setTimeout>;
};

/** The browser session an owner (`<session>:<generation>:<client>`) belongs to. */
const sessionOf = (owner: string) => owner.split(":")[0] ?? "";

/**
 * Human decisions are bound to the authenticated request and invalidated on detach, except
 * that an explicit control takeover hands pending confirmations to the new controlling page.
 */
export class Interactions {
  private readonly active = new Set<string>();
  private roots: string[];
  private lastFolderParent: string | undefined;
  private readonly context = new AsyncLocalStorage<string>();
  private readonly pending = new Map<string, Pending>();
  private readonly env: Readonly<NodeJS.ProcessEnv>;

  constructor(
    roots: readonly string[],
    private readonly emit: (owner: string, value: Interaction) => void,
    private readonly ended: (owner: string, id: string) => void = () => {},
    private readonly options: InteractionsOptions = {},
  ) {
    this.roots = [...roots];
    this.env = options.env ?? process.env;
  }

  attach(owner: string) {
    this.active.add(owner);
    const session = sessionOf(owner);
    for (const pending of this.pending.values())
      if (pending.heir === session) {
        pending.owner = owner;
        delete pending.heir;
      }
  }

  /**
   * Explicit control takeover: confirmations the previous controlling session owns,
   * or still waits to receive, move to the session taking control and are shown to its page
   * when that page attaches. Host file choosers stay with the page that opened them, so the
   * caller's detach cancels them.
   */
  handOff(fromSession: string, toSession: string) {
    if (fromSession === toSession) return;
    for (const [id, pending] of this.pending) {
      if (pending.chooser) continue;
      if (pending.owner !== undefined && sessionOf(pending.owner) === fromSession) {
        this.ended(pending.owner, id);
        pending.owner = undefined;
        pending.heir = toSession;
      } else if (pending.heir === fromSession) pending.heir = toSession;
    }
  }

  /** Cancels decisions still waiting for a session (all sessions when none is named). */
  revokeHandOffs(session?: string) {
    for (const [id, pending] of this.pending)
      if (pending.heir !== undefined && (session === undefined || pending.heir === session))
        this.settle(id, pending, null);
  }

  private settle(id: string, pending: Pending, value: PendingResult) {
    if (this.pending.get(id) !== pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if (pending.owner !== undefined) this.ended(pending.owner, id);
    pending.resolve(value);
  }

  /** Live-update configured workspace roots for future choosers without cancelling active runs. */
  setRoots(nextRoots: readonly string[]) {
    this.roots = [...nextRoots];
  }

  currentRoots(): readonly string[] {
    return [...this.roots];
  }

  rememberFolderParent(projectPath: string) {
    const parent = dirname(projectPath);
    if (parent && isAbsolute(parent)) this.lastFolderParent = parent;
  }

  page(): string {
    const owner = this.context.getStore();
    if (!owner || !this.active.has(owner)) throw new Error("Authenticated page is detached");
    return owner;
  }

  run<T>(owner: string, action: () => T): T {
    return this.context.run(owner, action);
  }

  currentOwner(): string {
    const owner = this.context.getStore();
    if (!owner || !this.active.has(owner)) throw new Error("This page is no longer active.");
    return owner;
  }

  private scheduleExpiration(pending: Pending, delayMs: number) {
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => this.settle(pending.interaction.id, pending, null), delayMs);
  }

  private refreshChooserTimer(pending: Pending) {
    const elapsed = Date.now() - pending.createdAt;
    const remainingCap = GATEWAY_LIMITS.maxChooserMs - elapsed;
    if (remainingCap <= 0) return;
    this.scheduleExpiration(pending, Math.min(GATEWAY_LIMITS.interactionMs, remainingCap));
  }

  private initialDirectoryFor(kind: PickKind): string | undefined {
    if (kind === "folder" || kind === "repository") return this.lastFolderParent;
    if (kind === "database-open" || kind === "database-create") {
      return code60Paths(this.env).databases;
    }
    return undefined;
  }

  private ask(interaction: Interaction, richResult = false): Promise<PendingResult> {
    const owner = this.context.getStore();
    if (!owner || !this.active.has(owner) || this.pending.size >= 16) return Promise.resolve(null);
    const initialDirectory =
      interaction.kind === "pick" ? this.initialDirectoryFor(interaction.picker) : undefined;
    return new Promise((resolve) => {
      const createdAt = Date.now();
      const pending: Pending = {
        owner,
        interaction,
        richResult,
        createdAt,
        resolve,
        timer: setTimeout(
          () => this.settle(interaction.id, pending, null),
          GATEWAY_LIMITS.interactionMs,
        ),
        ...(interaction.kind === "pick"
          ? {
              chooser: new HostChooser(this.roots, interaction.picker, {
                env: this.env,
                ...(initialDirectory ? { initialDirectory } : {}),
                ...(this.options.openProjectPaths
                  ? { openProjectPaths: this.options.openProjectPaths() }
                  : {}),
                ...(this.options.autoApproveEnabled
                  ? { autoApproveEnabled: this.options.autoApproveEnabled() }
                  : {}),
              }),
            }
          : {}),
      };
      this.pending.set(interaction.id, pending);
      this.emit(owner, interaction);
    });
  }

  async confirm(
    presentation: ConfirmationId,
    detail: string,
    title: string = confirmationPresentation[presentation].title,
  ): Promise<boolean> {
    return (await this.confirmOutcome(presentation, detail, title)) === "accepted";
  }

  /**
   * A confirmation with how it ended. The person's Cancel is `declined`; `unanswered` is no
   * answer at all (no page to show it, too many waiting, a timeout, a page that left), which a
   * caller that reports to an agent must never pass on as a refusal.
   */
  async confirmOutcome(
    presentation: ConfirmationId,
    detail: string,
    title: string = confirmationPresentation[presentation].title,
  ): Promise<ConfirmOutcome> {
    const answer = await this.ask({
      id: randomUUID(),
      kind: "confirm",
      presentation,
      title,
      detail,
    });
    return answer === true ? "accepted" : answer === false ? "declined" : "unanswered";
  }

  async confirmProject(
    detail: string,
    projectContext: ProjectConfirmContext,
    presentation: "open-project" | "open-search-project" = "open-project",
  ): Promise<ConfirmProjectResult> {
    const result = await this.ask(
      {
        id: randomUUID(),
        kind: "confirm",
        presentation,
        title: confirmationPresentation[presentation].title,
        detail,
        projectContext,
      },
      true,
    );
    if (result && typeof result === "object" && "accepted" in result) return result;
    return { accepted: false, disableAutoApprove: false, acknowledgeWarning: false };
  }

  async pick(kind: PickKind): Promise<string | null> {
    const result = await this.ask({
      id: randomUUID(),
      kind: "pick",
      picker: kind,
      title:
        kind === "folder"
          ? "Choose folder"
          : kind === "repository"
            ? "Choose repository"
            : kind === "database-create"
              ? "Create database"
              : "Open database",
      detail: "Choose a location on the computer running Code60.",
    });
    return typeof result === "string" ? result : null;
  }

  async pickFolder(): Promise<PickResult | null> {
    const result = await this.ask(
      {
        id: randomUUID(),
        kind: "pick",
        picker: "folder",
        title: "Choose folder",
        detail: "Choose a location on the computer running Code60.",
      },
      true,
    );
    if (result && typeof result === "object" && "path" in result) return result;
    return null;
  }

  list(owner: string): Interaction[] {
    return [...this.pending.values()].filter((p) => p.owner === owner).map((p) => p.interaction);
  }

  async choices(owner: string, request: ChooserRequest) {
    const pending = this.pending.get(request.id);
    if (!pending || pending.owner !== owner || !pending.chooser)
      throw new Error("Chooser expired.");
    this.refreshChooserTimer(pending);
    return pending.chooser.list(request.directory, request.createDirectory, request.filter, {
      ...(request.showHidden !== undefined ? { showHidden: request.showHidden } : {}),
      ...(request.offset !== undefined ? { offset: request.offset } : {}),
      ...(request.rootsView !== undefined ? { rootsView: request.rootsView } : {}),
    });
  }

  async answer(owner: string, answer: InteractionAnswer) {
    const pending = this.pending.get(answer.id);
    if (!pending || pending.owner !== owner) throw new Error("Confirmation expired.");
    let result: PendingResult = answer.accepted;
    if (pending.chooser && answer.accepted) {
      if (!answer.choice) throw new Error("Choose a location.");
      const path = await pending.chooser.resolve(answer.choice, answer.filename, {
        ...(answer.acknowledgeWarning !== undefined
          ? { acknowledgeWarning: answer.acknowledgeWarning }
          : {}),
      });
      result = pending.richResult
        ? {
            path,
            disableAutoApprove: answer.disableAutoApprove === true,
            acknowledgeWarning: answer.acknowledgeWarning === true,
          }
        : path;
    } else if (!pending.chooser && pending.richResult) {
      if (
        answer.accepted &&
        pending.interaction.kind === "confirm" &&
        pending.interaction.projectContext?.restricted?.level === "warn" &&
        answer.acknowledgeWarning !== true
      ) {
        throw new Error(
          `Explicit confirmation is required for this folder: ${pending.interaction.projectContext.restricted.reason}`,
        );
      }
      result = {
        accepted: answer.accepted,
        disableAutoApprove: answer.accepted && answer.disableAutoApprove === true,
        acknowledgeWarning: answer.accepted && answer.acknowledgeWarning === true,
      };
    }
    if (this.pending.get(answer.id) !== pending || pending.owner !== owner)
      throw new Error("Confirmation expired.");
    this.settle(answer.id, pending, result);
  }

  detach(owner: string) {
    this.active.delete(owner);
    for (const [id, pending] of this.pending)
      if (pending.owner === owner) this.settle(id, pending, null);
  }

  close() {
    this.active.clear();
    for (const [id, pending] of this.pending) this.settle(id, pending, null);
  }
}
