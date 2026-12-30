import type { AgentSession, Agents } from "../agents/index.js";

/** A persisted operator hold applies to new processes and to turns on warm sessions. */
export class Admissions {
  private active = 0;
  constructor(private readonly hold: () => string | undefined) {}

  get remaining() {
    return this.active;
  }

  assertOpen() {
    if (this.hold())
      throw new Error("Server maintenance. Reconnect after the operator resumes work.");
  }

  private async admitted<T>(run: () => Promise<T>) {
    this.assertOpen();
    this.active++;
    try {
      return await run();
    } finally {
      this.active--;
    }
  }

  guard(agents: Agents): Agents {
    const wrap = (run: () => Promise<AgentSession>) =>
      this.admitted(async () => {
        const session = await run();
        const prompt = session.prompt.bind(session);
        session.prompt = (...args) => this.admitted(() => prompt(...args));
        return session;
      });
    const restore = agents.restore?.bind(agents);
    return {
      start: (...args) => wrap(() => agents.start(...args)),
      ...(restore
        ? { restore: (...args: Parameters<typeof restore>) => wrap(() => restore(...args)) }
        : {}),
    };
  }
}
