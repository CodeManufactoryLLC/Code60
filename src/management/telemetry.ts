import { existsSync } from "node:fs";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { DEV_TELEMETRY_NAMES, type DevTelemetryRecord } from "../contracts/index.js";
import { code60Paths, DEV_TELEMETRY_CURRENT, DEV_TELEMETRY_FILE } from "../platform/index.js";
import {
  type ErrorGroup,
  filterRecords,
  groupErrors,
  parseSince,
  parseTelemetryLines,
  type SpanStats,
  spanStats,
  summarize,
  type TelemetryFilter,
  type TelemetrySummary,
} from "./telemetry-analysis.js";

/**
 * `code60 telemetry`: reads contributor dev telemetry files directly, without the gateway, so
 * agents can inspect them (SEC-3.3; the gateway itself offers no read path, SEC-3.2.11).
 */
const HELP = `Usage: code60 telemetry [command] [options]

Inspect contributor dev telemetry (written only while CODE60_DEV_TELEMETRY=1).

Commands:
  summary              Errors, slow spans, event loop, memory, browser health, and what to look at first (default)
  errors               Error groups with stacks and causes
  slow                 Span latency by name: count, failures, p50/p95/p99/max
  spans                Matching span records, newest last
  run <runId>          One run's timeline: prompts, messages, tool calls, turns, errors
  tail                 The newest records as JSON lines (-f to follow)
  names                What each record name means
  path                 The telemetry directory and newest file
  clear                Delete telemetry files (asks first unless --yes)

Options:
  --dir <path>               Telemetry directory. Default: $CODE60_DEV_TELEMETRY_DIR, then
                             ./test-results/dev/state/code60/dev-telemetry (npm run dev), then
                             $XDG_STATE_HOME/code60/dev-telemetry
  --launch latest|all|<id>   Which process launches to read (default: latest gateway launch and
                             any launch that overlaps it)
  --since <30s|10m|2h|1d|ISO>
  --name <prefix>            Only records whose name starts with this, e.g. git. or gateway.operation
  --where <key=value>        Attribute or context match; repeatable
  --top <n>                  Rows for slow (default 15)
  --limit <n>                Rows for errors, spans, run and tail (default 20, 50, 400, 50)
  --full                     Do not shorten long text in run and tail
  --json                     Machine-readable output
  -f, --follow               Keep printing new records (tail)
  --yes                      Skip the confirmation for clear
`;

export interface TelemetryCliOptions {
  command: string;
  runId?: string;
  dir?: string;
  launch: string;
  since?: string;
  filter: TelemetryFilter;
  top: number;
  limit?: number;
  full: boolean;
  json: boolean;
  follow: boolean;
  yes: boolean;
}

const COMMANDS = ["summary", "errors", "slow", "spans", "run", "tail", "names", "path", "clear"];

export function parseTelemetryArgs(args: readonly string[]): TelemetryCliOptions | "help" {
  const options: TelemetryCliOptions = {
    command: "summary",
    launch: "latest",
    filter: {},
    top: 15,
    full: false,
    json: false,
    follow: false,
    yes: false,
  };
  const where: [string, string][] = [];
  const rest = [...args];
  if (rest[0] && !rest[0].startsWith("-")) options.command = rest.shift() as string;
  if (options.command === "help") return "help";
  if (!COMMANDS.includes(options.command))
    throw new Error(`Unknown telemetry command ${options.command}. Use code60 telemetry --help.`);
  if (options.command === "run") {
    const runId = rest.shift();
    if (!runId || runId.startsWith("-")) throw new Error("Use code60 telemetry run <runId>.");
    options.runId = runId;
  }
  const value = (flag: string) => {
    const next = rest.shift();
    if (next === undefined || next.startsWith("--")) throw new Error(`${flag} needs a value.`);
    return next;
  };
  const count = (flag: string) => {
    const parsed = Number(value(flag));
    if (!Number.isInteger(parsed) || parsed < 1)
      throw new Error(`${flag} needs a positive integer.`);
    return parsed;
  };
  while (rest.length) {
    const flag = rest.shift() as string;
    if (flag === "--help" || flag === "-h") return "help";
    else if (flag === "--dir") options.dir = value(flag);
    else if (flag === "--launch") options.launch = value(flag);
    else if (flag === "--since") options.since = value(flag);
    else if (flag === "--name") options.filter.name = value(flag);
    else if (flag === "--where") {
      const pair = value(flag);
      const at = pair.indexOf("=");
      if (at < 1) throw new Error("--where needs key=value.");
      where.push([pair.slice(0, at), pair.slice(at + 1)]);
    } else if (flag === "--top") options.top = count(flag);
    else if (flag === "--limit") options.limit = count(flag);
    else if (flag === "--full") options.full = true;
    else if (flag === "--json") options.json = true;
    else if (flag === "--follow" || flag === "-f") options.follow = true;
    else if (flag === "--yes") options.yes = true;
    else throw new Error(`Unknown option ${flag}. Use code60 telemetry --help.`);
  }
  if (where.length) options.filter.where = where;
  if (options.runId) options.filter.runId = options.runId;
  return options;
}

/** Where to read: an explicit directory, the contributor dev data root, then the user's state. */
export function telemetryDirectory(
  dir: string | undefined,
  env: Readonly<NodeJS.ProcessEnv>,
  cwd: string,
): string {
  if (dir) return resolve(cwd, dir);
  if (env.CODE60_DEV_TELEMETRY_DIR) return resolve(cwd, env.CODE60_DEV_TELEMETRY_DIR);
  const dev = join(
    resolve(cwd, env.CODE60_DEV_DATA_ROOT ?? "test-results/dev"),
    "state",
    "code60",
    "dev-telemetry",
  );
  if (existsSync(dev)) return dev;
  return code60Paths(env).devTelemetry;
}

export interface TelemetryFile {
  path: string;
  started: number;
  launch: string;
  /** Last write, so a long-lived process (the shell) still counts as part of a newer launch. */
  modified: number;
}

async function listFiles(directory: string): Promise<TelemetryFile[]> {
  const entries = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT")
      throw new Error(
        `No dev telemetry at ${directory}. Start Code60 with CODE60_DEV_TELEMETRY=1 (npm run dev -- --telemetry).`,
      );
    throw error;
  });
  const files: TelemetryFile[] = [];
  for (const entry of entries) {
    const match = DEV_TELEMETRY_FILE.exec(entry);
    if (!match) continue;
    const path = join(directory, entry);
    const info = await stat(path).catch(() => undefined);
    if (info)
      files.push({
        path,
        started: Number(match[1]),
        launch: match[2] as string,
        modified: info.mtimeMs,
      });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * The newest launch, plus every other launch still writing once it began, such as the desktop
 * shell that started the backend.
 */
export function selectFiles(files: readonly TelemetryFile[], launch: string): TelemetryFile[] {
  if (launch === "all") return [...files];
  if (launch !== "latest") return files.filter((file) => file.launch.startsWith(launch));
  const newest = files.reduce<TelemetryFile | undefined>(
    (best, file) => (!best || file.started > best.started ? file : best),
    undefined,
  );
  if (!newest) return [];
  const active = new Set(
    files
      .filter((file) => file.launch === newest.launch || file.modified >= newest.started)
      .map((file) => file.launch),
  );
  return files.filter((file) => active.has(file.launch));
}

async function load(
  directory: string,
  launch: string,
): Promise<{ records: DevTelemetryRecord[]; malformed: number; files: TelemetryFile[] }> {
  const files = selectFiles(await listFiles(directory), launch);
  const records: DevTelemetryRecord[] = [];
  let malformed = 0;
  for (const file of files) {
    const parsed = parseTelemetryLines(await readFile(file.path, "utf8"));
    records.push(...parsed.records);
    malformed += parsed.malformed;
  }
  records.sort((a, b) => a.ts.localeCompare(b.ts));
  return { records, malformed, files };
}

const clip = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit)}… [${text.length} chars]`;

/** Shortens every long string inside a value, for terminal and agent context budgets. */
function shorten(value: unknown, limit: number): unknown {
  if (typeof value === "string") return clip(value, limit);
  if (Array.isArray(value)) return value.map((item) => shorten(item, limit));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, shorten(item, limit)]),
    );
  return value;
}

const ms = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${value} ms`);
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

function formatErrors(groups: readonly ErrorGroup[], limit: number, stackLines: number): string[] {
  const lines: string[] = [];
  for (const group of groups.slice(0, limit)) {
    lines.push(
      `- x${group.count} ${group.name} [${group.procs.join(",")}] ${group.first} → ${group.last}`,
      `  ${group.errorName}: ${clip(group.message.split("\n")[0] ?? "", 300)}`,
    );
    if (group.frame) lines.push(`  at ${group.frame}`);
    const stack = group.stack?.split("\n").slice(1, 1 + stackLines) ?? [];
    for (const line of stack) lines.push(`    ${line.trim()}`);
    for (let cause = group.cause, depth = 0; cause && depth < 3; cause = cause.cause, depth++)
      lines.push(`  caused by ${cause.name}: ${clip(cause.message.split("\n")[0] ?? "", 300)}`);
    const attrs = group.attrs && JSON.stringify(shorten(group.attrs, 200));
    if (attrs && attrs !== "{}") lines.push(`  attrs ${clip(attrs, 600)}`);
    if (group.runIds.length) lines.push(`  runs ${group.runIds.join(", ")}`);
  }
  if (groups.length > limit) lines.push(`… ${groups.length - limit} more groups (--limit)`);
  return lines;
}

function formatSlow(stats: readonly SpanStats[], top: number): string[] {
  const lines = [
    "| span | n | failed | p50 | p95 | p99 | max |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of stats.slice(0, top))
    lines.push(
      `| ${row.key} | ${row.count} | ${row.failed} | ${row.p50} | ${row.p95} | ${row.p99} | ${row.max} |`,
    );
  if (stats.length > top) lines.push(`… ${stats.length - top} more (--top)`);
  return lines;
}

function formatSummary(summary: TelemetrySummary, directory: string, malformed: number): string {
  const lines = [
    `# Code60 dev telemetry`,
    `dir ${directory}`,
    `window ${summary.window.from ?? "-"} → ${summary.window.to ?? "-"} · ${summary.window.records} records · launches ${summary.launches.join(", ") || "-"}`,
    `processes ${Object.entries(summary.processes)
      .map(([proc, count]) => `${proc}=${count}`)
      .join(" ")}${malformed ? ` · ${malformed} unreadable lines skipped` : ""}`,
    "",
    "## Look here first",
    ...(summary.attention.length
      ? summary.attention.map((item) => `- ${item}`)
      : ["- Nothing stands out."]),
    "",
    `## Errors (${summary.errors.reduce((sum, group) => sum + group.count, 0)} in ${summary.errors.length} groups)`,
    ...(summary.errors.length ? formatErrors(summary.errors, 8, 4) : ["- none"]),
    "",
    "## Slowest spans (ms, by p95)",
    ...formatSlow(summary.slow, 12),
    "",
    "## Runtime",
  ];
  const loop = summary.eventLoop;
  lines.push(
    loop
      ? `- event loop: worst p99 ${ms(loop.worstP99Ms)}, worst max ${ms(loop.worstMaxMs)} over ${loop.samples} samples`
      : "- event loop: no samples yet (one every 10 s)",
  );
  lines.push(`- gc: ${summary.gc.pauses} pauses ≥ 20 ms, longest ${ms(summary.gc.maxMs)}`);
  const memory = summary.memory;
  if (memory)
    lines.push(
      `- memory: rss ${mb(memory.startRss)} → ${mb(memory.endRss)} (peak ${mb(memory.peakRss)}), heap ${mb(memory.startHeap)} → ${mb(memory.endHeap)}`,
    );
  if (summary.cpu)
    lines.push(
      `- cpu: mean ${summary.cpu.meanPercent}%, max ${summary.cpu.maxPercent}% of one core`,
    );
  lines.push(
    `- browser: ${summary.longTasks.count} long tasks (max ${ms(summary.longTasks.maxMs)}), ${summary.slowInteractions.count} slow interactions (max ${ms(summary.slowInteractions.maxMs)})`,
  );
  if (summary.dropped) lines.push(`- dropped records: ${summary.dropped}`);
  lines.push(
    "",
    "Next: `code60 telemetry errors`, `slow --name <prefix>`, `run <runId>`, `tail --name <prefix>`.",
  );
  return `${lines.join("\n")}\n`;
}

/** One line per record for a run timeline: offset, kind, name, duration, and the gist. */
function formatTimeline(records: readonly DevTelemetryRecord[], full: boolean): string {
  const start = Date.parse(records[0]?.ts ?? "");
  const limit = full ? Number.POSITIVE_INFINITY : 300;
  const lines: string[] = [];
  for (const record of records) {
    const offset = `+${((Date.parse(record.ts) - start) / 1000).toFixed(3)}s`;
    const attrs = record.attrs ?? {};
    let gist: string;
    if (record.name === "run.event") {
      const { type, runId: _runId, at: _at, agent: _agent, ...rest } = attrs;
      gist = `${String(type)} ${JSON.stringify(shorten(rest, limit))}`;
    } else {
      gist = JSON.stringify(shorten(attrs, full ? limit : 160));
    }
    const duration = record.durMs === undefined ? "" : ` ${ms(Math.round(record.durMs))}`;
    const outcome = record.outcome && record.outcome !== "ok" ? ` ${record.outcome}` : "";
    const error = record.err ? ` ✖ ${record.err.name}: ${clip(record.err.message, limit)}` : "";
    lines.push(`${offset} ${record.kind} ${record.name}${duration}${outcome} ${gist}${error}`);
  }
  return `${lines.join("\n")}\n`;
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("Explicit consent is required. Supply --yes to delete dev telemetry.");
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(?:es)?$/i.test((await input.question(`${question} [y/N] `)).trim());
  } finally {
    input.close();
  }
}

export async function runTelemetryCli(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  io: {
    write: (text: string) => void;
    cwd: string;
    now: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {
    write: (text) => process.stdout.write(text),
    cwd: process.cwd(),
    now: Date.now,
  },
): Promise<void> {
  const options = parseTelemetryArgs(args);
  if (options === "help") {
    io.write(HELP);
    return;
  }
  const directory = telemetryDirectory(options.dir, env, io.cwd);
  const out = (value: unknown, text: () => string) =>
    io.write(options.json ? `${JSON.stringify(value, null, 2)}\n` : text());
  if (options.command === "names") {
    out(
      DEV_TELEMETRY_NAMES,
      () =>
        `${Object.entries(DEV_TELEMETRY_NAMES)
          .map(([name, meaning]) => `${name}\n  ${meaning}`)
          .join("\n")}\n`,
    );
    return;
  }
  if (options.command === "path") {
    const files = await listFiles(directory).catch(() => []);
    const current = await readFile(join(directory, DEV_TELEMETRY_CURRENT), "utf8")
      .then((text) => JSON.parse(text) as unknown)
      .catch(() => null);
    out(
      { directory, files: files.length, newest: files[files.length - 1]?.path, current },
      () => `${directory}\n${files[files.length - 1]?.path ?? "(no files yet)"}\n`,
    );
    return;
  }
  if (options.command === "clear") {
    const files = await listFiles(directory);
    if (!files.length) {
      io.write("No dev telemetry files to delete.\n");
      return;
    }
    let bytes = 0;
    for (const file of files) bytes += (await stat(file.path)).size;
    if (
      !options.yes &&
      !(await confirm(`Delete ${files.length} dev telemetry files (${mb(bytes)}) in ${directory}?`))
    )
      return;
    for (const file of files) await rm(file.path, { force: true });
    await rm(join(directory, DEV_TELEMETRY_CURRENT), { force: true });
    io.write(`Deleted ${files.length} files.\n`);
    return;
  }
  const filter: TelemetryFilter = {
    ...options.filter,
    ...(options.since ? { sinceMs: parseSince(options.since, io.now()) } : {}),
  };
  // A run may span launches; read them all unless one was named.
  const launch = options.command === "run" && options.launch === "latest" ? "all" : options.launch;
  const { records, malformed } = await load(directory, launch);
  const selected = filterRecords(records, filter);
  switch (options.command) {
    case "summary": {
      const summary = summarize(selected);
      out(summary, () => formatSummary(summary, directory, malformed));
      return;
    }
    case "errors": {
      const groups = groupErrors(selected);
      const limit = options.limit ?? 20;
      out(groups.slice(0, limit), () =>
        groups.length ? `${formatErrors(groups, limit, 12).join("\n")}\n` : "No errors.\n",
      );
      return;
    }
    case "slow": {
      const stats = spanStats(selected);
      out(stats.slice(0, options.top), () => `${formatSlow(stats, options.top).join("\n")}\n`);
      return;
    }
    case "spans": {
      const spans = selected
        .filter((record) => record.kind === "span")
        .slice(-(options.limit ?? 50));
      out(
        spans,
        () => `${spans.map((record) => JSON.stringify(shorten(record, 300))).join("\n")}\n`,
      );
      return;
    }
    case "run": {
      const timeline = selected.slice(-(options.limit ?? 400));
      if (!timeline.length) throw new Error(`No telemetry for run ${options.runId}.`);
      out(timeline, () => formatTimeline(timeline, options.full));
      return;
    }
    case "tail": {
      const limit = options.limit ?? 50;
      const print = (list: readonly DevTelemetryRecord[]) => {
        for (const record of list)
          io.write(`${JSON.stringify(options.full ? record : shorten(record, 400))}\n`);
      };
      print(selected.slice(-limit));
      if (!options.follow) return;
      let seen = records.length;
      const sleep = io.sleep ?? ((wait: number) => new Promise((done) => setTimeout(done, wait)));
      for (;;) {
        await sleep(500);
        const next = await load(directory, options.launch);
        print(filterRecords(next.records.slice(seen), filter));
        seen = next.records.length;
      }
    }
  }
}
