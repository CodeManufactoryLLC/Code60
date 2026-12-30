import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { type BrowserSession, GATEWAY_LIMITS } from "../bridge/index.js";
import { CODE60_VERSION } from "../core/index.js";

const EXPIRED_PROOF_TTL_MS = 15 * 60_000;
const MAX_EXPIRED_PROOFS = 64;

export const sameSecret = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
/** `device` names the remembered LAN device a session came from. */
type Session = { token: string; expires: number; scope: string; device?: string };

/** Browser tokens are required in both optional and required pairing modes. */
export class Sessions {
  private readonly proofs = new Map<string, { expires: number; scope: string }>();
  private readonly expiredProofs = new Map<string, { expires: number; scope: string }>();
  private readonly sessions = new Map<string, Session>();
  private controller: string | undefined;
  private lastLanProof: string | undefined;
  generation = 0;
  constructor(
    private readonly now: () => number = Date.now,
    private readonly randomNumber: (maximum: number) => number = randomInt,
  ) {}
  private proofHash(scope: string, proof: string) {
    return createHash("sha256").update(`${scope}:${proof}`).digest("hex");
  }
  private recordExpired(scope: string, proof: string, now: number) {
    const key = this.proofHash(scope, proof);
    this.expiredProofs.delete(key);
    this.expiredProofs.set(key, { expires: now + EXPIRED_PROOF_TTL_MS, scope });
    while (this.expiredProofs.size > MAX_EXPIRED_PROOFS) {
      const oldest = this.expiredProofs.keys().next().value;
      if (oldest === undefined) break;
      this.expiredProofs.delete(oldest);
    }
  }
  prune() {
    const now = this.now();
    for (const [code, proof] of this.proofs)
      if (proof.expires <= now) {
        this.recordExpired(proof.scope, code, now);
        this.proofs.delete(code);
      }
    for (const [hash, entry] of this.expiredProofs)
      if (entry.expires <= now) this.expiredProofs.delete(hash);
    for (const [token, session] of this.sessions)
      if (session.expires <= now) {
        this.sessions.delete(token);
        if (this.controller === token) {
          this.controller = undefined;
          this.generation++;
        }
      }
  }
  hasProof(scope: string) {
    const now = this.now();
    return [...this.proofs.values()].some((proof) => proof.scope === scope && proof.expires > now);
  }
  proof(scope = "local") {
    this.prune();
    if (this.proofs.size >= GATEWAY_LIMITS.sessions)
      throw new Error("Too many pairing requests. Try again later.");
    // The desktop owner can prepare a single-use access key before leaving.
    // Only the dedicated email-gated link accepts this longer credential.
    const internet = scope.startsWith("internet:");
    const proof = scope.startsWith("lan:")
      ? this.lanProof()
      : randomBytes(internet ? 16 : 8).toString("hex");
    this.proofs.set(proof, {
      expires: this.now() + (internet ? GATEWAY_LIMITS.sessionMs : GATEWAY_LIMITS.pairingMs),
      scope,
    });
    return proof;
  }
  pair(proof: string, scope = "local"): BrowserSession {
    this.prune();
    if (/^\d{6}$/.test(proof)) proof = `${proof.slice(0, 3)}-${proof.slice(3)}`;
    if (this.proofs.get(proof)?.scope !== scope) {
      if (scope.startsWith("internet:"))
        throw Error("Could not pair this browser. Check the key or generate a new one on Desktop.");
      if (this.expiredProofs.has(this.proofHash(scope, proof)))
        throw new Error(
          "This pairing code has expired (codes last 60 seconds). Generate a new code and try again.",
        );
      throw new Error(
        "Pairing code not recognized. Check the code or generate a new one and try again.",
      );
    }
    if (this.sessions.size >= GATEWAY_LIMITS.sessions)
      throw new Error("Too many browser sessions. Try again later.");
    this.proofs.delete(proof);
    return this.connect(scope);
  }
  private lanProof(): string {
    // Keep leading zeroes and reject collisions without an unbounded retry loop.
    for (let attempt = 0; attempt < 32; attempt++) {
      const digits = this.randomNumber(1_000_000).toString().padStart(6, "0");
      const proof = `${digits.slice(0, 3)}-${digits.slice(3)}`;
      if (proof === this.lastLanProof || this.proofs.has(proof)) continue;
      this.lastLanProof = proof;
      return proof;
    }
    throw new Error("Could not create a pairing code. Try again.");
  }
  connect(scope = "local"): BrowserSession {
    this.prune();
    if (this.sessions.size >= GATEWAY_LIMITS.sessions)
      throw new Error("Too many browser sessions. Try again later.");
    const token = randomBytes(32).toString("hex");
    this.sessions.set(token, { token, expires: this.now() + GATEWAY_LIMITS.sessionMs, scope });
    if (!this.controller) {
      this.controller = token;
      this.generation++;
    }
    return this.describe(token, scope);
  }
  reset() {
    this.proofs.clear();
    this.expiredProofs.clear();
    this.sessions.clear();
    this.controller = undefined;
    this.generation++;
  }
  authenticate(value: string | undefined, scope = "local") {
    this.prune();
    if (!value || !/^[a-f0-9]{64}$/.test(value) || this.sessions.get(value)?.scope !== scope)
      throw new Error("Pair this browser with Code60 again.");
    return value;
  }
  describe(token: string, scope = "local"): BrowserSession {
    this.authenticate(token, scope);
    return {
      token,
      controlling: this.controller === token,
      generation: this.generation,
      version: CODE60_VERSION,
    };
  }
  assertController(token: string, generation: unknown, scope = "local") {
    this.authenticate(token, scope);
    if (this.controller !== token || String(this.generation) !== String(generation))
      throw new Error("This browser does not control Code60. Take control and retry.");
  }
  takeControl(token: string, scope = "local") {
    this.authenticate(token, scope);
    const previous = this.controller;
    if (previous !== token) {
      this.controller = token;
      this.generation++;
    }
    return { previous, session: this.describe(token, scope) };
  }
  tokens(prefix: string): string[] {
    return [...this.sessions]
      .filter(([, session]) => session.scope.startsWith(prefix))
      .map(([token]) => token);
  }
  revoke(prefix: string): string[] {
    for (const [code, proof] of this.proofs)
      if (proof.scope.startsWith(prefix)) this.proofs.delete(code);
    for (const [hash, entry] of this.expiredProofs)
      if (entry.scope.startsWith(prefix)) this.expiredProofs.delete(hash);
    const revoked: string[] = [];
    for (const [token, session] of this.sessions)
      if (session.scope.startsWith(prefix)) {
        revoked.push(token);
        this.sessions.delete(token);
        if (this.controller === token) {
          this.controller = undefined;
          this.generation++;
        }
      }
    return revoked;
  }
  /** Records which remembered LAN device a live session belongs to, so Forget can end it. */
  bindDevice(token: string, device: string) {
    const session = this.sessions.get(token);
    if (session) session.device = device;
  }
  deviceId(token: string | undefined) {
    this.prune();
    return token ? this.sessions.get(token)?.device : undefined;
  }
  deviceSessions(devices: readonly string[]): string[] {
    return [...this.sessions]
      .filter(([, session]) => session.device !== undefined && devices.includes(session.device))
      .map(([token]) => token);
  }
  /** Ends every session of the given remembered LAN devices at once. */
  revokeDevices(devices: readonly string[]): string[] {
    const revoked = this.deviceSessions(devices);
    for (const token of revoked) {
      this.sessions.delete(token);
      if (this.controller === token) {
        this.controller = undefined;
        this.generation++;
      }
    }
    return revoked;
  }
  clearProofs(prefix: string) {
    for (const [code, proof] of this.proofs)
      if (proof.scope.startsWith(prefix)) this.proofs.delete(code);
    for (const [hash, entry] of this.expiredProofs)
      if (entry.scope.startsWith(prefix)) this.expiredProofs.delete(hash);
  }
  get controlling() {
    return this.controller;
  }
}
