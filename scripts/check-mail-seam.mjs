import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripComments } from "./check-test-hygiene.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const SOURCE_FILE = /\.(?:[cm]?ts|tsx|mjs)$/;
const TEST_FILE = /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/;
/** The mailbox's delivery module: the only code that may turn automatic mail into a turn. */
const MAIL_MODULE = "src/application/mail/";
const ROUTES_FILE = "src/contracts/mail-routes.ts";
/** The builders of an automatic `PromptSender`, read by name from these files. */
const BUILDER_FILES = ["src/core/senders.ts", "src/application/host-messages.ts"];
const ADVICE = `post it with postAutomatic(route, to, payload) using a route in MAIL_ROUTES (${ROUTES_FILE})`;

/**
 * A conversation send of text Code60 generated itself:
 * - `sendAutomatic(`, the project chat's automatic send;
 * - `origin: "automatic"`, a prompt marked automatic by hand;
 * - a send call (`send…(`, `reply(`, `runTurn(`) given the legacy `"automatic"` origin;
 * - `.sendTask(`, a task turn sent into a chat by code rather than typed by the person.
 */
const DIRECT_SENDS = [
  /\bsendAutomatic\s*\(/g,
  /\borigin\s*:\s*["'`]automatic["'`](?!\s*\|)/g,
  /\b(?:send\w*|reply|runTurn)\s*\((?:[^()]|\([^()]*\))*?,\s*["'`]automatic["'`]\s*[,)]/g,
  /\.sendTask\s*\(/g,
];

/**
 * The mailbox's own turn sender (Agent Comms Part 3, KB-ARCH-009): the batch the delivery
 * scheduler sends is the one path every route should take, so building it is not a direct send.
 */
const MAILBOX_SENDER = "mailSender";

/** Names of the automatic sender builders exported by `BUILDER_FILES`, but the mailbox's own. */
export function senderBuilders(base = root) {
  const names = new Set();
  for (const file of BUILDER_FILES) {
    const path = join(base, file);
    if (!existsSync(path)) continue;
    for (const [, name] of readFileSync(path, "utf8").matchAll(
      /export\s+function\s+(\w+Sender)\s*\(/g,
    ))
      if (name !== MAILBOX_SENDER) names.add(name);
  }
  return [...names];
}

/** Calls of a builder (not its declaration), which hand an automatic sender to a send. */
function builderPattern(builders) {
  if (!builders.length) return undefined;
  return new RegExp(`(?<!function\\s+)\\b(?:${builders.join("|")})\\s*\\(`, "g");
}

/** Allowed route ids: the keys of `MAIL_ROUTES`, or none until the route table exists. */
export function mailRoutes(base = root) {
  const path = join(base, ROUTES_FILE);
  return existsSync(path) ? routeKeys(readFileSync(path, "utf8")) : [];
}

/** Top-level keys of the object literal assigned to `MAIL_ROUTES` in a source text. */
export function routeKeys(source) {
  const text = stripComments(source);
  const start = text.search(/\bMAIL_ROUTES\b[^=]*=\s*\{/);
  if (start < 0) return [];
  const keys = [];
  let depth = 0;
  let expectKey = false;
  for (let i = text.indexOf("{", start); i < text.length; i++) {
    const char = text[i];
    if (char === '"' || char === "'" || char === "`") {
      const end = closingQuote(text, i);
      const after = text.slice(end + 1).match(/^\s*:/);
      if (depth === 1 && expectKey && after) keys.push(text.slice(i + 1, end));
      i = end;
      expectKey = false;
      continue;
    }
    if (char === "{" || char === "[" || char === "(") {
      depth++;
      expectKey = depth === 1;
    } else if (char === "}" || char === "]" || char === ")") {
      depth--;
      if (depth === 0) break;
    } else if (char === "," && depth === 1) expectKey = true;
    else if (depth === 1 && expectKey && /[A-Za-z_$]/.test(char)) {
      const match = text.slice(i).match(/^([A-Za-z_$][\w$]*)\s*:/);
      if (match) keys.push(match[1]);
      expectKey = false;
    } else if (!/\s/.test(char)) expectKey = false;
  }
  return keys;
}

function closingQuote(text, open) {
  for (let i = open + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === text[open]) return i;
  }
  return text.length;
}

/**
 * What one production source file does: how many direct automatic sends it holds, and the route
 * of each `postAutomatic(` call (`null` when the route is not a string literal). Declarations
 * (`function postAutomatic(`, `postAutomatic(route: …)`) are not calls.
 */
export function scanSource(source, builders = senderBuilders()) {
  const text = stripComments(source);
  const patterns = [...DIRECT_SENDS, builderPattern(builders)].filter(Boolean);
  const sends = patterns.reduce((sum, pattern) => sum + (text.match(pattern) ?? []).length, 0);
  const routes = [];
  for (const match of text.matchAll(/(?<!function\s+)\bpostAutomatic\s*\(\s*/g)) {
    const rest = text.slice(match.index + match[0].length);
    if (/^[\w$]+\s*\??\s*:/.test(rest)) continue;
    const literal = rest.match(/^(["'])([^"'\\\n]*)\1\s*[,)]/);
    routes.push(literal ? literal[2] : null);
  }
  return { sends, routes };
}

/**
 * Today's legacy automatic sends, with how many each file holds and why. Each route task of the
 * mailbox spec moves its sites to `postAutomatic` and deletes its entries; the list ends empty.
 */
export const LEGACY_SENDS = {
  "src/application/controller.ts": {
    count: 3,
    reason: "Wires HostChats.sendAutomatic and sendTask into the coordinator, plans and reviews",
  },
  "src/application/conversation-coordinator.ts": {
    count: 1,
    reason: "Coordinator sendAutomatic: Work Owner items (deliverSpecItem)",
  },
  "src/application/host-chats.ts": {
    count: 5,
    reason: "HostChats.sendAutomatic and the Continue task turn",
  },
  "src/application/host-messages.ts": {
    count: 3,
    reason: "automaticSender picks the builder for each project chat kind",
  },
  "src/application/host-plans.ts": {
    count: 2,
    reason: "HostPlans sends an accepted plan (plan.accepted.project)",
  },
  "src/application/host-reviews.ts": {
    count: 1,
    reason: "HostReviews sends review feedback as a task turn",
  },
  "src/application/relay-service.ts": {
    count: 6,
    reason:
      "Relay inbox of worker results, systemInbox of briefs (ApplicationAgents.briefRelay, build questions), deliverSchedules, accepted plans and review feedback",
  },
  "src/application/spec-chat-host.ts": {
    count: 5,
    reason:
      "SpecChatHost.sendAutomatic: Work Owner items; and Part 3's mail batch into a live Work Owner (sendTask, automaticSender)",
  },
  "src/core/run.ts": {
    count: 2,
    reason: "Turn primitive: records the automatic origin, and its own automatic Continue",
  },
  "src/core/workflow-engine.ts": {
    count: 1,
    reason: "Workflow child turns (workflow.worker, workflow.verifier), not conversation mail",
  },
};

/** Pure comparison of the findings with the legacy allowlist and the route table. */
export function mailSeamFailures(findings, routes, legacy = LEGACY_SENDS) {
  const failures = [];
  const known = new Set(routes);
  for (const [file, { sends, routes: posted }] of Object.entries(findings)) {
    const allowed = legacy[file]?.count ?? 0;
    if (sends > allowed)
      failures.push(
        `${file}: ${sends} direct automatic send(s) to a conversation, ${allowed} allowed; ${ADVICE}`,
      );
    for (const route of posted) {
      if (route === null)
        failures.push(
          `${file}: postAutomatic is called with a non-literal route; pass the route id as a string literal from MAIL_ROUTES`,
        );
      else if (!known.has(route))
        failures.push(
          `${file}: postAutomatic route "${route}" is not in MAIL_ROUTES; add it to ${ROUTES_FILE}`,
        );
    }
  }
  for (const [file, { count }] of Object.entries(legacy)) {
    const actual = findings[file]?.sends ?? 0;
    if (actual < count)
      failures.push(
        `${file}: LEGACY_SENDS allows ${count} direct automatic send(s) but ${actual} found; lower or remove the entry in scripts/check-mail-seam.mjs`,
      );
  }
  return failures;
}

function* sourceFiles(directory) {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (SOURCE_FILE.test(entry) && !TEST_FILE.test(entry) && !entry.endsWith(".d.mts"))
      yield path;
  }
}

/** Findings for every production source file under src/, outside the mailbox's module. */
export function scanRepository(base = root) {
  const builders = senderBuilders(base);
  const findings = {};
  for (const path of sourceFiles(join(base, "src"))) {
    const file = relative(base, path).replaceAll("\\", "/");
    if (file.startsWith(MAIL_MODULE)) continue;
    const found = scanSource(readFileSync(path, "utf8"), builders);
    if (found.sends || found.routes.length) findings[file] = found;
  }
  return findings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const failures = mailSeamFailures(scanRepository(), mailRoutes());
  if (failures.length) {
    console.error("Mail seam check failed:");
    for (const line of failures) console.error(`- ${line}`);
    process.exitCode = 1;
  } else console.log("Mail seam: every automatic send goes through the mailbox or a legacy site.");
}
