import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import {
  CHAT_STATE_LIMITS,
  CHAT_STATE_UNAVAILABLE,
  type ChatState,
  DECISION_OUTCOMES,
  type DecisionOutcome,
  OPTION_CARD_LIMITS,
  type OptionCard,
  optionCardSchema,
  parseAskOptions,
  parseRecordState,
  type RecordStateArgs,
  renderChatState,
} from "../bridge/index.js";
import { hostPlatform, PRIVATE_FILE_MODE, privateDirectory } from "../platform/index.js";
import { verifyRelayStorage } from "./relay-storage.js";

/**
 * Format of each line of a chat's `state.jsonl`. Readers skip line types they do not know
 * (`VER-4.2.4`) and refuse a line written in a newer format (`VER-4.2.1`).
 */
const CHAT_STATE_FORMAT = 1;

/**
 * One saved line. `scope` names the Undo checkpoint that was latest when the change was
 * recorded; a `rewind` line drops every earlier change of its scope, as Undo of that request.
 * `ask` shows the person a card of questions and `close` ends it, so Undo of the request that
 * asked removes the card, and Undo of the person's answer opens it again. `revise` replaces an
 * open card's questions in place, and `close` says how the card ended when the writer knew.
 */
type StateLine =
  | { format: 1; at: string; type: "record"; scope?: string; change: RecordStateArgs }
  | { format: 1; at: string; type: "ask"; scope?: string; card: OptionCard }
  | { format: 1; at: string; type: "revise"; scope?: string; card: OptionCard }
  | {
      format: 1;
      at: string;
      type: "close";
      scope?: string;
      cardId: string;
      outcome?: DecisionOutcome;
    }
  | { format: 1; at: string; type: "rewind"; scope: string };
type KeptLine = Exclude<StateLine, { type: "rewind" }>;

const emptyState = (): ChatState => ({ tried: [], artifacts: [] });

/** Applies one recorded change to a state, as `code60_record_state` describes. */
function apply(state: ChatState, change: RecordStateArgs, at: string): ChatState {
  if (change.done) {
    const next = emptyState();
    if (state.goal) next.closed = { goal: state.goal, reason: change.reason ?? "", at };
    next.updatedAt = at;
    return next;
  }
  const next: ChatState = { ...state, tried: [...state.tried], artifacts: [...state.artifacts] };
  if (change.goal !== undefined) {
    next.goal = change.goal;
    delete next.closed;
  }
  if (change.phase !== undefined)
    next.phase = { name: change.phase, reason: change.reason ?? "", at };
  if (change.next !== undefined) next.next = change.next;
  if (change.tried)
    next.tried = [...next.tried, { ...change.tried, at }].slice(-CHAT_STATE_LIMITS.tried);
  if (change.artifact) {
    const { label, ref } = change.artifact;
    next.artifacts = [
      ...next.artifacts.filter((entry) => entry.label !== label),
      { label, ref, at },
    ].slice(-CHAT_STATE_LIMITS.artifacts);
  }
  next.updatedAt = at;
  return next;
}

/** The state a log describes: every change in order, less those a later rewind dropped. */
export function foldChatState(lines: readonly StateLine[]): ChatState {
  return keptLines(lines).reduce(
    (state, line) => (line.type === "record" ? apply(state, line.change, line.at) : state),
    emptyState(),
  );
}

/** Every line in order, less those a later rewind dropped. */
function keptLines(lines: readonly StateLine[]): KeptLine[] {
  let kept: KeptLine[] = [];
  for (const line of lines) {
    if (line.type === "rewind") kept = kept.filter((entry) => entry.scope !== line.scope);
    else kept.push(line);
  }
  return kept;
}

/** The cards a log leaves open, oldest first. */
function foldOptionCards(lines: readonly StateLine[]): OptionCard[] {
  const open = new Map<string, OptionCard>();
  for (const line of keptLines(lines)) {
    if (line.type === "ask") open.set(line.card.id, line.card);
    // A card that was replaced keeps its place among the open ones.
    else if (line.type === "revise" && open.has(line.card.id)) open.set(line.card.id, line.card);
    else if (line.type === "close") open.delete(line.cardId);
  }
  return [...open.values()];
}

export const CARD_CLOSED = "This card is no longer open.";

class StateDamaged extends Error {}

const parses = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** Parses saved lines. A torn last line (a crash during an append) is ignored. */
export function parseStateLog(text: string): StateLine[] {
  const raw = text.split("\n");
  const torn = raw.pop();
  const lines: StateLine[] = [];
  const parse = (item: string, last: boolean) => {
    if (!item.trim()) return;
    let value: unknown;
    try {
      value = JSON.parse(item);
    } catch {
      if (last) return;
      throw new StateDamaged("A line of the working state is not valid JSON");
    }
    if (typeof value !== "object" || value === null || Array.isArray(value))
      throw new StateDamaged("A line of the working state is not an object");
    const entry = value as Record<string, unknown>;
    if (typeof entry.format !== "number" || !Number.isSafeInteger(entry.format))
      throw new StateDamaged("A line of the working state has no format");
    if (entry.format > CHAT_STATE_FORMAT)
      throw new Error(
        "A newer version of Code60 wrote this chat's working state. Update Code60 to read it.",
      );
    if (typeof entry.at !== "string")
      throw new StateDamaged("A line of the working state has no time");
    const scope = typeof entry.scope === "string" ? { scope: entry.scope } : {};
    if (entry.type === "record") {
      const change = parseRecordState(entry.change);
      lines.push({ format: 1, at: entry.at, type: "record", ...scope, change });
    } else if (entry.type === "ask" || entry.type === "revise") {
      const card = optionCardSchema.safeParse(entry.card);
      if (!card.success) throw new StateDamaged("A saved question card is not valid");
      lines.push({ format: 1, at: entry.at, type: entry.type, ...scope, card: card.data });
    } else if (entry.type === "close") {
      if (typeof entry.cardId !== "string") throw new StateDamaged("A closed card has no ID");
      // An outcome this version does not know is left out; the card is closed either way.
      const outcome = DECISION_OUTCOMES.find((each) => each === entry.outcome);
      lines.push({
        format: 1,
        at: entry.at,
        type: "close",
        ...scope,
        cardId: entry.cardId,
        ...(outcome ? { outcome } : {}),
      });
    } else if (entry.type === "rewind") {
      if (typeof entry.scope !== "string") throw new StateDamaged("A rewind line has no scope");
      lines.push({ format: 1, at: entry.at, type: "rewind", scope: entry.scope });
    }
    // Other types come from a newer writer of the same format; skip them.
  };
  for (const item of raw) parse(item, false);
  if (torn !== undefined) parse(torn, true);
  return lines;
}

/**
 * The saved working state of one orchestrator chat, at `<root>/.code60/state.jsonl`: an
 * append-only log of `code60_record_state` changes, the cards of `code60_ask_options` and Undo
 * rewinds, folded into the current state and the cards still open. A log that cannot be read is never changed; the chat is told its state is unavailable.
 */
export class ChatStateLog {
  private lines: StateLine[] = [];
  private state: ChatState = emptyState();
  private cards: OptionCard[] = [];
  /** Bytes of the file that hold whole lines; anything after them is a torn append. */
  private size = 0;
  /** Whether the file is longer than `size`, after an append a crash cut short. */
  private torn = false;
  /** Whether the last whole line lacks its newline. */
  private unterminated = false;
  private failure: string | undefined;
  private writes: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly path: string,
    private readonly strict: boolean,
    private readonly now: () => Date,
  ) {}

  /** Opens the log under `root`. Never throws: a log it cannot read is reported as unavailable. */
  static async open(
    root: string,
    options: { strict?: boolean; now?: () => Date } = {},
  ): Promise<ChatStateLog> {
    const directory = join(root, ".code60");
    const log = new ChatStateLog(
      join(directory, "state.jsonl"),
      options.strict ?? false,
      options.now ?? (() => new Date()),
    );
    try {
      await log.directory(directory);
      await log.load();
    } catch (error) {
      log.failure = error instanceof Error ? error.message : String(error);
    }
    return log;
  }

  /** The current state, or undefined when the saved record could not be read. */
  current(): ChatState | undefined {
    return this.failure === undefined ? this.state : undefined;
  }

  /** The cards that wait for the person, oldest first. */
  openCards(): readonly OptionCard[] {
    return this.cards;
  }

  /**
   * Runs one `code60_ask_options` call under `scope`: shows a card, replaces an open one in
   * place, or takes one back. `answered` says whether the person's answer to a card already
   * waits to be sent; such a card is not replaced under them.
   */
  async ask(
    args: unknown,
    scope: string | undefined,
    answered: (cardId: string) => boolean = () => false,
  ): Promise<unknown> {
    const parsed = parseAskOptions(args);
    if ("withdraw" in parsed) {
      await this.close(parsed.withdraw, scope, "withdrawn");
      return { withdrawn: parsed.withdraw };
    }
    const { replace, ...asked } = parsed;
    if (replace !== undefined)
      return this.serial(async () => {
        const current = this.cards.find(({ id }) => id === replace);
        if (!current) throw new Error(CARD_CLOSED);
        if (answered(replace))
          throw new Error(
            "The person already answered this card, and the answer is on its way to you. Wait for it.",
          );
        const at = this.now().toISOString();
        await this.append({
          format: CHAT_STATE_FORMAT,
          at,
          type: "revise",
          ...(scope === undefined ? {} : { scope }),
          card: { ...asked, id: current.id, askedAt: current.askedAt, revisedAt: at },
        });
        return {
          shown: true,
          cardId: current.id,
          replaced: true,
          note: "The card keeps its place and what the person had filled in where the questions are the same.",
        };
      });
    return this.serial(async () => {
      if (this.cards.length >= OPTION_CARD_LIMITS.open)
        throw new Error(
          `${OPTION_CARD_LIMITS.open} cards already wait for the person. Withdraw one first: ${this.cards.map(({ id, title }) => `${id} (${title})`).join(", ")}`,
        );
      const at = this.now().toISOString();
      const card = { id: randomUUID(), ...asked, askedAt: at };
      await this.append({
        format: CHAT_STATE_FORMAT,
        at,
        type: "ask",
        ...(scope === undefined ? {} : { scope }),
        card,
      });
      return {
        shown: true,
        cardId: card.id,
        note: "The person sees this card in the chat. Their answer arrives as a message that names this cardId.",
      };
    });
  }

  /** Ends an open card under `scope`, with how it ended; one that is not open is an error. */
  close(cardId: string, scope: string | undefined, outcome?: DecisionOutcome): Promise<void> {
    return this.serial(async () => {
      if (!this.cards.some(({ id }) => id === cardId)) throw new Error(CARD_CLOSED);
      await this.append({
        format: CHAT_STATE_FORMAT,
        at: this.now().toISOString(),
        type: "close",
        ...(scope === undefined ? {} : { scope }),
        cardId,
        ...(outcome ? { outcome } : {}),
      });
    });
  }

  /** The text shown to the chat at the start of a turn. */
  snapshot(): string {
    return this.failure === undefined
      ? renderChatState(this.state, CHAT_STATE_LIMITS.snapshot)
      : CHAT_STATE_UNAVAILABLE;
  }

  /** Records one `code60_record_state` call under `scope` and returns the new state. */
  async record(args: unknown, scope: string | undefined): Promise<{ state: ChatState }> {
    const change = parseRecordState(args);
    return this.serial(async () => {
      const line: StateLine = {
        format: CHAT_STATE_FORMAT,
        at: this.now().toISOString(),
        type: "record",
        ...(scope === undefined ? {} : { scope }),
        change,
      };
      await this.append(line);
      return { state: this.state };
    });
  }

  /** Drops what was recorded under `scope`, as Undo of the request that opened it. */
  rewind(scope: string): Promise<void> {
    return this.serial(async () => {
      if (!this.lines.some((line) => line.type !== "rewind" && line.scope === scope)) return;
      await this.append({
        format: CHAT_STATE_FORMAT,
        at: this.now().toISOString(),
        type: "rewind",
        scope,
      });
    });
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(() => {
      if (this.failure !== undefined)
        throw new Error(`Code60 cannot change this chat's working state: ${this.failure}`);
      return operation();
    });
    this.writes = result.catch(() => {});
    return result;
  }

  private async directory(path: string): Promise<void> {
    await privateDirectory(path);
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Unsafe working state folder");
    if (this.strict) await verifyRelayStorage(path, true);
  }

  private async checkFile(): Promise<boolean> {
    const info = await lstat(this.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!info) return false;
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Unsafe working state file");
    if (this.strict) await verifyRelayStorage(this.path, false);
    return true;
  }

  private async load(): Promise<void> {
    if (!(await this.checkFile())) return;
    const file = await hostPlatform().openNoFollow(this.path, constants.O_RDONLY);
    try {
      const { size } = await file.stat();
      if (size > CHAT_STATE_LIMITS.bytes) throw new Error("The working state file is too large");
      const bytes = Buffer.alloc(size);
      let count = 0;
      while (count < size) {
        const result = await file.read(bytes, count, size - count, count);
        if (!result.bytesRead) break;
        count += result.bytesRead;
      }
      if (count !== size) throw new Error("The working state changed while it was read");
      const text = bytes.toString("utf8");
      this.lines = parseStateLog(text);
      this.state = foldChatState(this.lines);
      this.cards = foldOptionCards(this.lines);
      // A last line without its newline is whole when it parses, and torn when it does not.
      const tail = text.slice(text.lastIndexOf("\n") + 1);
      const whole = !tail.trim() || parses(tail);
      this.size = whole ? size : Buffer.byteLength(text.slice(0, text.length - tail.length));
      this.torn = !whole;
      this.unterminated = whole && tail.trim() !== "";
    } finally {
      await file.close();
    }
  }

  private async append(line: StateLine): Promise<void> {
    const data = `${this.unterminated ? "\n" : ""}${JSON.stringify(line)}\n`;
    const bytes = Buffer.byteLength(data);
    if (this.size + bytes > CHAT_STATE_LIMITS.bytes)
      throw new Error(
        "This chat's working state is full. Start a new chat to keep recording working state.",
      );
    const exists = await this.checkFile();
    const file = await hostPlatform().openNoFollow(
      this.path,
      exists
        ? constants.O_WRONLY | constants.O_APPEND
        : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      { mode: PRIVATE_FILE_MODE },
    );
    try {
      // Cut a torn append off through the handle already checked, so the log stays whole lines.
      if (this.torn) await file.truncate(this.size);
      await file.write(data);
    } finally {
      await file.close();
    }
    this.size += bytes;
    this.torn = false;
    this.unterminated = false;
    this.lines.push(line);
    this.state = foldChatState(this.lines);
    this.cards = foldOptionCards(this.lines);
  }
}
