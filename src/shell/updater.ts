import { createPublicKey, verify } from "node:crypto";
import { userErrorMessage } from "../platform/index.js";

// Every decision about application updates (SEC-4.4). Electron's updater is reached only through
// the ports below, which `main.ts` supplies; nothing here downloads or runs anything by itself.

/** Asks the running Code60 to update itself: `Code60 --update`. The switch is the user's consent. */
const UPDATE_SWITCH = "--update";

/** Whether a command line asks Code60 to update itself. The first entry is the program. */
export function updateRequested(argv: readonly string[]): boolean {
  return argv.slice(1).includes(UPDATE_SWITCH);
}

/** Where releases are read from. Compiled into the package; never taken from a setting. */
export type UpdateFeed =
  | { provider: "github"; owner: string; repo: string }
  | { provider: "generic"; url: string };

/**
 * What a package was built to trust. It lives inside the application archive, whose integrity
 * Electron checks at start, so it cannot be edited after the package is built.
 */
export interface UpdatePolicy {
  feed: UpdateFeed;
  /** Linux: the Ed25519 public key (base64 DER) that signs release metadata. */
  metadataKey: string | null;
  /** macOS: whether the package carries a release signature rather than an ad-hoc one. */
  releaseSigned: boolean;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** A semantic version without build metadata: x.y.z, or x.y.z-prerelease. */
const VERSION =
  /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z-]{1,32}(?:\.[0-9A-Za-z-]{1,32}){0,7}))?$/;
const SHA512 = /^[A-Za-z0-9+/]{86}==$/;

function feedOf(value: unknown): UpdateFeed | null {
  if (typeof value !== "object" || value === null) return null;
  const feed = value as Record<string, unknown>;
  if (feed.provider === "github")
    return typeof feed.owner === "string" &&
      typeof feed.repo === "string" &&
      NAME.test(feed.owner) &&
      NAME.test(feed.repo)
      ? { provider: "github", owner: feed.owner, repo: feed.repo }
      : null;
  if (feed.provider !== "generic" || typeof feed.url !== "string") return null;
  let url: URL;
  try {
    url = new URL(feed.url);
  } catch {
    return null;
  }
  // A plain-HTTP feed is accepted only on this computer's loopback address, for test builds.
  const loopback = url.protocol === "http:" && url.hostname === "127.0.0.1";
  if ((url.protocol !== "https:" && !loopback) || url.username || url.password || url.search)
    return null;
  return { provider: "generic", url: url.href.replace(/\/$/, "") };
}

/** Reads the policy a package was built with. Anything malformed means no policy, so no updates. */
export function parseUpdatePolicy(text: string): UpdatePolicy | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { feed, metadataKey, releaseSigned } = value as Record<string, unknown>;
  const parsed = feedOf(feed);
  if (!parsed) return null;
  const named = (item: unknown) =>
    typeof item === "string" && item.length > 0 && item.length <= 512 ? item : null;
  return {
    feed: parsed,
    metadataKey: named(metadataKey),
    releaseSigned: releaseSigned === true,
  };
}

export type UpdateSupport =
  /** `publisher`: on Windows, the publisher every downloaded package must be signed by. */
  { supported: true; publisher?: string } | { supported: false; reason: string };

export interface UpdateSupportInputs {
  packaged: boolean;
  os: string;
  /**
   * Windows: the publisher named by the running program's own valid code signature, or null when
   * it has none. An update must carry the same one, so no publisher has to be written down.
   */
  publisher: string | null;
  /** Linux: whether this process runs from an AppImage file. */
  appImage: boolean;
  policy: UpdatePolicy | null;
}

/**
 * Whether this Code60 can update itself. A build with nothing to verify an update against never
 * updates (SEC-4.4.6): it tells the user why instead.
 */
export function updateSupport(inputs: UpdateSupportInputs): UpdateSupport {
  const no = (reason: string): UpdateSupport => ({ supported: false, reason });
  if (!inputs.packaged) return no("Code60 is running from source. Update it with Git.");
  if (!inputs.policy) return no("This build was made without an update source.");
  const unsigned = "This is an unsigned build, so it cannot verify an update. Install a newer one.";
  if (inputs.os === "win32")
    return inputs.publisher ? { supported: true, publisher: inputs.publisher } : no(unsigned);
  if (inputs.os === "darwin")
    return inputs.policy.releaseSigned ? { supported: true } : no(unsigned);
  if (!inputs.appImage) return no("This install is updated by installing a newer package.");
  return inputs.policy.metadataKey ? { supported: true } : no(unsigned);
}

/** Whether a version is a prerelease, such as 1.0.0-alpha.3. */
export function prerelease(version: string): boolean {
  return VERSION.exec(version)?.[4] !== undefined;
}

/** Semantic-version precedence of two prerelease tags; no tag ranks above any tag. */
function comparePrerelease(a: string | undefined, b: string | undefined): number {
  if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? 1 : -1;
  const left = a.split(".");
  const right = b.split(".");
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const x = left[index];
    const y = right[index];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    const numeric = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (numeric[0] && numeric[1]) return Number(x) < Number(y) ? -1 : 1;
    if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Whether `offered` is later than `current` by semantic-version precedence. A release build
 * never moves to a prerelease, and a version that cannot be parsed is refused.
 */
export function newerVersion(current: string, offered: string): boolean {
  const a = VERSION.exec(current);
  const b = VERSION.exec(offered);
  if (!a || !b) return false;
  if (b[4] !== undefined && a[4] === undefined) return false;
  for (let index = 1; index <= 3; index++) {
    const difference = Number(b[index]) - Number(a[index]);
    if (difference !== 0) return difference > 0;
  }
  return comparePrerelease(b[4], a[4]) > 0;
}

interface UpdateFile {
  name: string;
  /** Base64 SHA-512 of the file. */
  sha512: string;
}

/** What a release offers: read from the feed, and trusted only after `verifyManifest`. */
export interface UpdateOffer {
  version: string;
  files: UpdateFile[];
}

/** Name of the signed release metadata for one target, beside the packages in a release. */
export function manifestName(os: string, arch: string): string {
  return `update-${os}-${arch}.json`;
}

/** The address of a release file on the feed. */
export function feedFile(feed: UpdateFeed, name: string): string {
  return feed.provider === "github"
    ? `https://github.com/${feed.owner}/${feed.repo}/releases/latest/download/${name}`
    : `${feed.url}/${name}`;
}

/**
 * Checks release metadata against the key the package was built with and returns what it says.
 * The signature is Ed25519 over the exact bytes. Null means: do not trust this release.
 */
export function verifyManifest(
  body: Uint8Array,
  signature: string,
  metadataKey: string,
): UpdateOffer | null {
  try {
    const key = createPublicKey({
      key: Buffer.from(metadataKey, "base64"),
      format: "der",
      type: "spki",
    });
    if (key.asymmetricKeyType !== "ed25519") return null;
    if (!/^[A-Za-z0-9+/]{86}==\s*$/.test(signature)) return null;
    if (!verify(null, body, key, Buffer.from(signature.trim(), "base64"))) return null;
    const value = JSON.parse(Buffer.from(body).toString("utf8")) as Record<string, unknown>;
    if (typeof value.version !== "string" || !VERSION.test(value.version)) return null;
    if (!Array.isArray(value.files) || value.files.length === 0 || value.files.length > 16)
      return null;
    const files: UpdateFile[] = [];
    for (const file of value.files as Record<string, unknown>[]) {
      if (typeof file?.name !== "string" || !NAME.test(file.name)) return null;
      if (typeof file.sha512 !== "string" || !SHA512.test(file.sha512)) return null;
      files.push({ name: file.name, sha512: file.sha512 });
    }
    return { version: value.version, files };
  } catch {
    return null;
  }
}

/**
 * Whether the updater is about to download exactly what the signed metadata describes: the same
 * version, and every file it would fetch listed there with the same checksum.
 */
export function offerMatches(signed: UpdateOffer, offered: UpdateOffer): boolean {
  if (signed.version !== offered.version || offered.files.length === 0) return false;
  return offered.files.every((file) =>
    signed.files.some((entry) => entry.name === file.name && entry.sha512 === file.sha512),
  );
}

export type UpdateState =
  | { kind: "idle" }
  | { kind: "unsupported"; reason: string }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "available"; version: string }
  | { kind: "downloading"; version: string }
  | { kind: "ready"; version: string }
  | { kind: "failed"; reason: string };

/** The tray's update entry for a state. */
export function updateMenuLabel(state: UpdateState): { label: string; enabled: boolean } {
  switch (state.kind) {
    case "checking":
      return { label: "Checking for updates…", enabled: false };
    case "downloading":
      return { label: `Downloading Code60 ${state.version}…`, enabled: false };
    case "available":
      return { label: `Download Code60 ${state.version}…`, enabled: true };
    case "ready":
      return { label: `Restart to install Code60 ${state.version}…`, enabled: true };
    default:
      return { label: "Check for updates…", enabled: true };
  }
}

export interface UpdatePorts {
  /** Asks the feed what the latest release is. Downloads no package. */
  check(): Promise<UpdateOffer | null>;
  /** Fetches the signed release metadata and its signature. */
  manifest(): Promise<{ body: Uint8Array; signature: string }>;
  /**
   * Downloads the offered package, checks it against the checksum in the offer and, on macOS, its
   * code signature; rejects when a check fails. Resolves with the files it downloaded.
   */
  download(): Promise<readonly string[]>;
  /** The publisher named by a downloaded file's valid, trusted code signature, or null. */
  publisher(file: string): Promise<string | null>;
  /** Deletes downloaded files that must not be installed. */
  discard(files: readonly string[]): Promise<void>;
  /** Quits Code60 and installs the downloaded package. */
  install(): void;
  /** Asks the person at this computer. Never called when they already asked on a command line. */
  confirm(step: "download" | "install", version: string): Promise<boolean>;
  /** Tells the person the outcome of a check they asked for. */
  tell(message: string, detail: string): Promise<void>;
  /**
   * Lets the person know that an automatic check found a newer, verified release. It only points
   * them at the menu entry; the download and the install are still confirmed there.
   */
  announce(version: string): void;
}

/**
/**
 * Who started a request. `ask` is the menu entry, which confirms the download and the install;
 * `given` is the command-line switch, the user's consent to the whole update; `background` is
 * the opt-in automatic check, which reads release metadata and never downloads (SEC-4.4.4).
 */
export type UpdateConsent = "ask" | "given" | "background";

/**
 * Fixed, user-facing reasons: the state, the tray and the command line say only these. Feed and
 * network text never reaches a log or the backend (SEC-4.4.8).
 */
const REASONS = {
  check: "Code60 could not reach the update source.",
  verify: "The update could not be verified, so it was not installed.",
  download: "The update could not be downloaded or verified, so it was not installed.",
} as const;

/** The publisher check's own refusal, which has no words of the update source's to show. */
const WRONG_PUBLISHER = new Error("publisher");

/**
 * What the dialog says: the fixed reason, then what the update source or the network said, after
 * credential redaction and within a bound (SEC-4.4.8). Only the person at this computer sees it.
 */
function told(reason: string, error: unknown): string {
  const said = error === WRONG_PUBLISHER ? undefined : userErrorMessage(error);
  return said === undefined ? reason : `${reason}\n\nDetails: ${said}`;
}

/**
 * Takes one update from request to install. Nothing is downloaded or installed until the user
 * asks (SEC-4.4.4): with the menu entry the download and the install are each confirmed, and the
 * command-line switch is consent to both. An automatic check, which the user turns on, stops
 * once it knows whether a verified newer release exists.
 */
export class Updater {
  #state: UpdateState;
  #busy = false;
  /** The last version the user was offered, so an automatic check announces each one once. */
  #announced: string | null = null;

  constructor(
    private readonly options: {
      support: UpdateSupport;
      policy: UpdatePolicy | null;
      currentVersion: string;
      ports: UpdatePorts;
      onChange?: (state: UpdateState) => void;
    },
  ) {
    this.#state = options.support.supported
      ? { kind: "idle" }
      : { kind: "unsupported", reason: options.support.reason };
  }

  get state(): UpdateState {
    return this.#state;
  }

  #set(state: UpdateState): UpdateState {
    this.#state = state;
    this.options.onChange?.(state);
    return state;
  }

  /**
   * Runs the next step for the current state. `consent: "given"` is the command-line request,
   * which goes from check to install without a dialog; `"ask"` is the menu entry;
   * `"background"` is an automatic check, which shows no dialog and downloads nothing.
   */
  async request(consent: UpdateConsent): Promise<UpdateState> {
    const { support, ports } = this.options;
    if (!support.supported) {
      if (consent === "ask") await ports.tell("Code60 cannot update itself", support.reason);
      return this.#state;
    }
    if (this.#busy) return this.#state;
    // A downloaded update waits for the user; an automatic check has nothing to add.
    if (consent === "background" && this.#state.kind === "ready") return this.#state;
    this.#busy = true;
    try {
      return await this.#run(consent);
    } finally {
      this.#busy = false;
    }
  }

  async #run(consent: UpdateConsent): Promise<UpdateState> {
    const { ports, policy, currentVersion, support } = this.options;
    const publisher = support.supported ? support.publisher : undefined;
    const ask = consent === "ask";
    let version = this.#state.kind === "ready" ? this.#state.version : null;
    if (version === null) {
      this.#set({ kind: "checking" });
      let offer: UpdateOffer | null;
      try {
        offer = await ports.check();
      } catch (error) {
        if (ask) await ports.tell("No update was installed", told(REASONS.check, error));
        return this.#set({ kind: "failed", reason: REASONS.check });
      }
      if (!offer || !newerVersion(currentVersion, offer.version)) {
        if (ask) await ports.tell("Code60 is up to date", `You have version ${currentVersion}.`);
        return this.#set({ kind: "current" });
      }
      if (policy?.metadataKey) {
        let failure: unknown;
        const signed = await ports
          .manifest()
          .then(({ body, signature }) => verifyManifest(body, signature, policy.metadataKey ?? ""))
          .catch((error: unknown) => {
            failure = error;
            return null;
          });
        if (!signed || !offerMatches(signed, offer)) {
          if (ask) await ports.tell("No update was installed", told(REASONS.verify, failure));
          return this.#set({ kind: "failed", reason: REASONS.verify });
        }
      }
      version = offer.version;
      this.#set({ kind: "available", version });
      // Each version is announced once, and never one the user has already been offered.
      const unseen = this.#announced !== version;
      this.#announced = version;
      if (consent === "background") {
        if (unseen) ports.announce(version);
        return this.#state;
      }
      if (ask && !(await ports.confirm("download", version))) return this.#state;
      this.#set({ kind: "downloading", version });
      try {
        const files = await ports.download();
        if (publisher !== undefined) {
          // Windows: every downloaded file must be signed by the publisher of the running program.
          const signers = await Promise.all(files.map((file) => ports.publisher(file)));
          if (files.length === 0 || signers.some((signer) => signer !== publisher)) {
            await ports.discard(files).catch(() => {});
            throw WRONG_PUBLISHER;
          }
        }
      } catch (error) {
        if (ask) await ports.tell("No update was installed", told(REASONS.download, error));
        return this.#set({ kind: "failed", reason: REASONS.download });
      }
      this.#set({ kind: "ready", version });
    }
    if (ask && !(await ports.confirm("install", version))) return this.#state;
    ports.install();
    return this.#state;
  }
}

/** How long after the shell starts the first automatic check waits. */
export const AUTOMATIC_CHECK_DELAY_MS = 2 * 60_000;
/** The least time between two automatic checks. */
export const AUTOMATIC_CHECK_INTERVAL_MS = 24 * 60 * 60_000;

/** A clock and a one-shot timer; the default is the process's own. */
export interface ScheduleTimers {
  now(): number;
  /** Runs `run` once after `milliseconds`; the returned function cancels it. */
  after(milliseconds: number, run: () => void): () => void;
}

const processTimers: ScheduleTimers = {
  now: () => Date.now(),
  after(milliseconds, run) {
    const timer = setTimeout(run, milliseconds);
    // A pending check never keeps the shell alive.
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};

/**
 * The opt-in automatic update check (SEC-4.4.4). While it is on, it checks once shortly after
 * the shell starts and then at most once a day, one check at a time. It is off until `set(true)`,
 * which the shell calls only for the user's saved choice in a build that can verify an update.
 */
export class AutomaticUpdateChecks {
  #enabled = false;
  #cancel: (() => void) | null = null;
  #inFlight = false;
  #lastStarted: number | null = null;
  readonly #timers: ScheduleTimers;

  constructor(
    private readonly options: {
      /** Runs one automatic check. Its failure is the Updater's to report, never thrown here. */
      check(): Promise<unknown>;
      timers?: ScheduleTimers;
    },
  ) {
    this.#timers = options.timers ?? processTimers;
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  /** Turns automatic checks on or off. Turning them on again never checks sooner than due. */
  set(enabled: boolean): void {
    this.#enabled = enabled;
    this.#cancel?.();
    this.#cancel = null;
    if (enabled && !this.#inFlight) this.#schedule();
  }

  #schedule(): void {
    const due =
      this.#lastStarted === null
        ? AUTOMATIC_CHECK_DELAY_MS
        : Math.max(0, this.#lastStarted + AUTOMATIC_CHECK_INTERVAL_MS - this.#timers.now());
    this.#cancel = this.#timers.after(due, () => void this.#tick());
  }

  async #tick(): Promise<void> {
    this.#cancel = null;
    if (!this.#enabled || this.#inFlight) return;
    this.#inFlight = true;
    this.#lastStarted = this.#timers.now();
    try {
      await this.options.check();
    } catch {
      // Silent: the Updater keeps only its fixed reason, shown in the menu (SEC-4.4.8).
    } finally {
      this.#inFlight = false;
      if (this.#enabled && !this.#cancel) this.#schedule();
    }
  }
}
