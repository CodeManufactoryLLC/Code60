import { randomInt, randomUUID } from "node:crypto";
import {
  type BrowserSession,
  buildMismatchMessage,
  type DesktopDecision,
  type DesktopRequest,
  desktopApprovalSchema,
} from "../bridge/index.js";
import { CODE60_VERSION } from "../core/index.js";

type Reply = (status: number, value: unknown) => void;
interface Pending {
  socket: object;
  request: DesktopRequest;
  expires: number;
  timer: ReturnType<typeof setTimeout>;
  reply?: Reply;
}

// One waiting socket per link. The number is only for comparison; knowing it
// or the request ID never gives another socket a way to claim a session.
export class DesktopApproval {
  private pending: Pending | undefined;
  private attempts: number[] = [];
  private finish(status: number, value: unknown) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.reply?.(status, value);
  }
  private expire() {
    if (this.pending && Date.now() >= this.pending.expires)
      this.finish(408, { error: "The request expired. Ask Desktop again." });
  }
  status() {
    this.expire();
    return this.pending?.reply ? this.pending.request : undefined;
  }
  disconnect(socket: object) {
    if (this.pending?.socket === socket) this.close();
  }
  close() {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = undefined;
  }
  receive(socket: object, body: unknown, reply: Reply) {
    this.expire();
    const input = desktopApprovalSchema.parse(body);
    if (input.version !== CODE60_VERSION)
      return reply(409, { error: buildMismatchMessage(input.version, CODE60_VERSION) });
    if (input.action === "request") {
      if (this.pending)
        return reply(409, { error: "Desktop already has a request. Try again in a minute." });
      const now = Date.now();
      this.attempts = this.attempts.filter((t) => t > now - 60000);
      if (this.attempts.length >= 5)
        return reply(429, { error: "Too many requests. Wait one minute." });
      this.attempts.push(now);
      const request = { id: randomUUID(), number: randomInt(100000, 1000000).toString() };
      const timer = setTimeout(() => this.expire(), 60000);
      timer.unref();
      this.pending = { socket, request, expires: now + 60000, timer };
      return reply(200, request);
    }
    const pending = this.pending;
    if (!pending || pending.socket !== socket || pending.request.id !== input.id)
      return reply(410, { error: "This request ended. Ask Desktop again." });
    if (input.action === "cancel") {
      this.finish(409, { error: "Request cancelled." });
      return reply(200, {});
    }
    if (pending.reply) return reply(409, { error: "Already waiting for Desktop." });
    pending.reply = reply;
  }
  // Only the controlling localhost operation can call this method.
  decide({ id, allow }: DesktopDecision, connect: () => BrowserSession) {
    if (this.status()?.id !== id) throw Error("This request is no longer available.");
    if (!allow) return this.finish(403, { error: "Desktop declined the request." });
    this.finish(200, connect());
  }
}
