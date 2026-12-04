#!/usr/bin/env node
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { createCode60Agent } from "./agent.js";
import { VERSION } from "./version.js";

if (process.argv.includes("--version")) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}

// stdout carries the ACP protocol. Anything else must go to stderr.
console.log = console.error;
console.info = console.error;
console.warn = console.error;
console.debug = console.error;

const stream = acp.ndJsonStream(
  Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
);
const agent = createCode60Agent();
const connection = agent.connect(stream);

/** Exit within this long after SIGTERM, even if a session hangs while shutting down. */
const SHUTDOWN_DEADLINE_MS = 4000;
let exiting = false;

function exit(code: number): void {
  if (exiting) return;
  exiting = true;
  const timer = setTimeout(() => process.exit(code), SHUTDOWN_DEADLINE_MS);
  timer.unref();
  agent
    .shutdown()
    .catch((err) =>
      console.error(
        `[code60] shutdown failed: ${err instanceof Error ? err.message : String(err)}`,
      ),
    )
    .finally(() => process.exit(code));
}

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(signal, () => exit(0));
}

connection.closed.then(
  () => exit(0),
  (err) => {
    console.error(
      `[code60] connection closed with error: ${err instanceof Error ? err.message : String(err)}`,
    );
    exit(1);
  },
);
