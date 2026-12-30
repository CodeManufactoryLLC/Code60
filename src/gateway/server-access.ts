import { createHash, createPublicKey, randomBytes, randomUUID, sign, verify } from "node:crypto";
import {
  type BrowserSession,
  GATEWAY_LIMITS,
  LAN_DEVICE_LIMITS,
  type LanDevice,
  type LanDeviceForget,
  lanDeviceForgetSchema,
  type ServerDeviceList,
} from "../bridge/index.js";
import { LanDevices, lanDeviceLabel } from "./lan-devices.js";
import type { Sessions } from "./sessions.js";

export const SERVER_ACCESS_VERSION = 1;

export function operatorPublicKey(encoded: string | undefined) {
  try {
    const key = createPublicKey({
      key: Buffer.from(encoded ?? "", "base64"),
      format: "der",
      type: "spki",
    });
    if (
      key.asymmetricKeyType === "ed25519" &&
      key.export({ format: "der", type: "spki" }).toString("base64") === encoded
    )
      return key;
  } catch {
    /* Invalid public key. */
  }
  throw new Error(
    "Set CODE60_OPERATOR_PUBLIC_KEY to the installation's base64 Ed25519 public key.",
  );
}

export type AccessCommand = "pair" | "devices" | "inspect" | LanDeviceForget;
export function accessCommand(command: unknown): AccessCommand {
  if (command === "pair" || command === "devices" || command === "inspect") return command;
  return lanDeviceForgetSchema.parse(command);
}
function payload(challenge: string, command: AccessCommand) {
  return Buffer.from(JSON.stringify(["code60-server", SERVER_ACCESS_VERSION, challenge, command]));
}
export function signedCommand(key: string, challenge: unknown, command: AccessCommand) {
  if (typeof challenge !== "string" || !/^[a-f0-9]{64}$/.test(challenge))
    throw Error("Invalid operator challenge.");
  return {
    version: SERVER_ACCESS_VERSION,
    challenge,
    command,
    signature: sign(null, payload(challenge, command), key).toString("base64"),
  };
}

/** Only the operator has the private key. The loopback token alone cannot issue a proof. */
export class ServerOperator {
  private readonly key;
  private readonly challenges = new Map<string, number>();
  readonly id: string;
  constructor(encoded: string | undefined) {
    this.key = operatorPublicKey(encoded);
    this.id = createHash("sha256")
      .update(this.key.export({ format: "der", type: "spki" }))
      .digest("hex");
  }
  challenge() {
    const challenge = randomBytes(32).toString("hex");
    if (this.challenges.size >= 32)
      this.challenges.delete(this.challenges.keys().next().value ?? "");
    this.challenges.set(challenge, Date.now() + GATEWAY_LIMITS.pairingMs);
    return { version: SERVER_ACCESS_VERSION, challenge };
  }
  authorize(value: unknown) {
    const { version, challenge, command, signature } = value as ReturnType<typeof signedCommand>;
    const expires = this.challenges.get(challenge);
    this.challenges.delete(challenge);
    const parsed = accessCommand(command);
    if (
      version !== SERVER_ACCESS_VERSION ||
      !expires ||
      expires <= Date.now() ||
      typeof signature !== "string" ||
      !verify(null, payload(challenge, parsed), this.key, Buffer.from(signature, "base64"))
    )
      throw new Error("Server operator authorization failed.");
    return parsed;
  }
}

/** Server credentials never enter JavaScript. Restrict the cookie to a dedicated HTTPS host. */
function cookiePrefix(origin: string) {
  return `__Host-code60-v1-${new URL(origin).port || "443"}=`;
}
export function deviceCookie(origin: string, credential = "") {
  return `${cookiePrefix(origin)}${credential}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${credential ? LAN_DEVICE_LIMITS.idleMs / 1000 : 0}`;
}
export function readDeviceCookie(origin: string, cookies: string | undefined) {
  const prefix = cookiePrefix(origin);
  const value = cookies
    ?.split(";")
    .map((field) => field.trim())
    .find((field) => field.startsWith(prefix))
    ?.slice(prefix.length);
  return value && /^[0-9a-f]{64}$/.test(value) ? value : undefined;
}

/** Device changes share a queue with pairing so an in-flight resume cannot escape a revocation. */
export class ServerAccess {
  private readonly temporary = new Map<string, Omit<LanDevice, "sessions">>();
  private readonly store: LanDevices;
  private queue: Promise<unknown> = Promise.resolve();
  readonly scope: string;
  constructor(
    root: string,
    readonly origin: string,
    readonly name: string,
    readonly operator: ServerOperator,
    private readonly sessions: Sessions,
    private readonly disconnect: (tokens: string[]) => Promise<void>,
    private readonly maintenance?: string,
  ) {
    const binding = createHash("sha256")
      .update(JSON.stringify([operator.id, origin]))
      .digest("hex");
    this.scope = `server:${binding}`;
    this.store = new LanDevices(root, Date.now, binding);
  }
  async load() {
    await this.store.load();
  }
  private serial<T>(action: () => Promise<T>) {
    const task = this.queue.then(action);
    this.queue = task.catch(() => {});
    return task;
  }
  private async refresh() {
    this.sessions.prune();
    for (const id of this.temporary.keys())
      if (!this.sessions.deviceSessions([id]).length) this.temporary.delete(id);
    await this.drop(await this.store.expire());
  }
  private async drop(ids: string[]) {
    if (!ids.length) return;
    for (const id of ids) this.temporary.delete(id);
    await this.disconnect(this.sessions.revokeDevices(ids));
  }
  describe(session: BrowserSession): BrowserSession {
    const deviceId = this.sessions.deviceId(session.token);
    if (!deviceId) throw new Error("Pair this browser with Code60 again.");
    return {
      ...session,
      server: {
        name: this.name,
        ...(this.maintenance ? { maintenance: this.maintenance } : {}),
        deviceId,
        controller: this.sessions.deviceId(this.sessions.controlling) ?? null,
      },
    };
  }
  private list(): ServerDeviceList {
    const saved = this.store
      .list()
      .map(({ hash: _hash, ...entry }) => ({ ...entry, remembered: true }));
    const temporary = [...this.temporary.values()].map((entry) => ({
      ...entry,
      remembered: false,
    }));
    return {
      devices: [...saved, ...temporary].map((entry) => ({
        ...entry,
        sessions: this.sessions.deviceSessions([entry.id]).length,
      })),
      controller: this.sessions.deviceId(this.sessions.controlling) ?? null,
      error: this.store.error,
    };
  }
  devices(check?: () => void) {
    return this.serial(async () => {
      await this.refresh();
      check?.();
      return this.list();
    });
  }
  revoke(target: LanDeviceForget, check?: () => void) {
    return this.serial(async () => {
      check?.();
      // Temporary tabs remain revocable even when a newer enrollment file is read-only.
      const ids =
        "id" in target && this.temporary.has(target.id) ? [] : await this.store.forget(target);
      this.sessions.clearProofs(this.scope);
      await this.drop("all" in target ? [...ids, ...this.temporary.keys()] : [target.id]);
      return this.list();
    });
  }
  pair(code: string, agent: string | undefined, remember: boolean) {
    return this.serial(async () => {
      await this.refresh();
      const paired = this.sessions.pair(code, this.scope);
      const id = randomUUID();
      this.sessions.bindDevice(paired.token, id);
      if (!remember) {
        const now = Date.now();
        this.temporary.set(id, {
          id,
          origin: this.origin,
          label: lanDeviceLabel(agent),
          pairedAt: now,
          lastSeenAt: now,
        });
        return { session: this.describe(paired), credential: undefined };
      }
      try {
        const prior = this.store.list();
        const device = await this.store.remember(this.origin, agent);
        if (!device) throw Error(this.store.error ?? "Cannot remember this browser.");
        const kept = new Set(this.store.list().map((entry) => entry.id));
        await this.drop(prior.filter((entry) => !kept.has(entry.id)).map((entry) => entry.id));
        this.sessions.bindDevice(paired.token, device.id);
        return {
          session: this.describe(this.sessions.describe(paired.token, this.scope)),
          credential: device.credential,
        };
      } catch (error) {
        await this.drop([id]);
        throw error;
      }
    });
  }
  resume(credential: string) {
    return this.serial(async () => {
      await this.refresh();
      const id = await this.store.resume(this.origin, credential);
      if (!id) return null;
      const session = this.sessions.connect(this.scope);
      this.sessions.bindDevice(session.token, id);
      return this.describe(session);
    });
  }
}
