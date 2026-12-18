// The Factory benchmark's tasks. Each is a small project as it is first committed, an approved
// spec for it, and acceptance tests that no agent ever sees: a run copies only `files` into the
// project it builds in, and `hidden` is copied beside the finished work afterwards, to grade it.
// No provider calls, so the routine suite can test them.

import { ROSTER_TASK } from "./factory-benchmark-task-roster.mjs";

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

const TALLY_FILES = {
  "package.json": json({
    name: "tally",
    version: "1.0.0",
    private: true,
    type: "module",
    scripts: { test: "node --test" },
  }),
  "README.md": `# Tally

A small expense ledger with no dependencies. It needs Node.js 22 or later.

- \`src/ledger.js\` keeps entries in memory.
- \`npm test\` runs every test under \`test/\` with Node's own test runner.
`,
  "src/ledger.js": `const entries = [];

/** Keeps an entry and returns it. */
export function addEntry(entry) {
  entries.push(entry);
  return entry;
}

/** Every entry, oldest first. */
export function listEntries() {
  return entries.map((entry) => ({ ...entry }));
}

/** Forgets every entry. */
export function clearEntries() {
  entries.length = 0;
}
`,
  "test/ledger.test.js": `import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { addEntry, clearEntries, listEntries } from "../src/ledger.js";

beforeEach(() => clearEntries());

test("lists entries oldest first", () => {
  addEntry({ date: "2026-03-01", amount: "4.50", category: "coffee" });
  addEntry({ date: "2026-03-02", amount: "12.00", category: "lunch" });
  assert.deepEqual(
    listEntries().map((entry) => entry.date),
    ["2026-03-01", "2026-03-02"],
  );
});
`,
};

const TALLY_SPEC = {
  title: "Monthly report with budgets",
  intent:
    "Tally only keeps raw entries. People want to see what they spent in a month by category, and which categories went over a budget, from the command line. Amounts must be exact, so they are kept as whole cents.",
  requirements: [
    {
      id: "REQ-1.1",
      title: "Parse an amount",
      section: "Money",
      text: 'When parseAmount(text), exported from src/money.js, is given a string of digits with an optional decimal point followed by one or two digits ("12", "12.3", "12.34"), the module shall return the amount as a whole number of cents (1200, 1230, 1234), ignoring spaces around it. If the input is anything else (not a string, empty, negative, more than two decimals, or with a thousands separator), then it shall throw a RangeError.',
    },
    {
      id: "REQ-1.2",
      title: "Format an amount",
      section: "Money",
      text: 'When formatAmount(cents), exported from src/money.js, is given a whole number of cents that is zero or more, the module shall return it as text with exactly two decimals and no separators (5 gives "0.05", 1230 gives "12.30"). If the input is anything else, then it shall throw a RangeError.',
    },
    {
      id: "REQ-2.1",
      title: "Normalize a category",
      section: "Categories",
      text: 'When normalizeCategory(name), exported from src/categories.js, is given a string, the module shall return it trimmed, in lower case, with each run of white space inside it made one space. If the result is empty or the input is not a string, then it shall return "uncategorized".',
    },
    {
      id: "REQ-3.1",
      title: "Validate and store an entry",
      section: "Ledger",
      dependsOn: ["REQ-1.1", "REQ-2.1"],
      text: "When addEntry({ date, amount, category }) in src/ledger.js is called, the ledger shall keep and return an object with exactly the keys date, cents and category, where cents comes from parseAmount(amount) and category from normalizeCategory(category). If date is not a real calendar date written YYYY-MM-DD (2026-02-30 is not one), then it shall throw a RangeError and keep nothing. listEntries() shall return copies of the kept entries, oldest first.",
    },
    {
      id: "REQ-4.1",
      title: "Report a month",
      section: "Report",
      dependsOn: ["REQ-3.1", "REQ-1.2"],
      text: 'When monthlyReport(entries, month), exported from src/report.js, is given kept entries and a month written YYYY-MM, the module shall return { month, total, byCategory } for the entries dated in that month: total is the formatted sum, and byCategory is a list of { category, total, count } with total formatted, ordered by the largest sum first and then by category name. With no entries in the month, total shall be "0.00" and byCategory empty.',
    },
    {
      id: "REQ-4.2",
      title: "Find categories over budget",
      section: "Report",
      dependsOn: ["REQ-4.1", "REQ-2.1"],
      text: 'When overBudget(report, budgets), exported from src/report.js, is given a report and an object of category names to amounts as text ({ "Coffee": "10" }), the module shall return a list of { category, over } for each category in the report whose total is more than its budget, where over is the formatted difference, ordered by category name. Budget names shall be normalized first, and a category with no budget shall be left out.',
    },
    {
      id: "REQ-5.1",
      title: "Print a report from a file",
      section: "Command line",
      dependsOn: ["REQ-4.1", "REQ-3.1"],
      text: 'When "node bin/tally.js report <file> <month>" is run and the file holds a JSON list of { date, amount, category } entries, the program shall print "Total <month>: <total>" and then one line "<category>: <total> (<count>)" for each category in report order, and exit with code 0. If an argument is missing, or the file cannot be read, is not such a list, or holds an entry the ledger refuses, then it shall print one line starting "tally:" to standard error, print nothing to standard output, and exit with code 2.',
    },
    {
      id: "REQ-6.1",
      title: "Keep the tests passing",
      section: "Tests",
      text: "When npm test is run after the change, every test under test/ shall pass, and each new module shall have tests there. The project shall still have no dependencies.",
    },
  ],
  design: {
    summary:
      "Four small ES modules and one script, each with one job. Money is whole cents everywhere inside the program; text amounts exist only at the edges (parseAmount on the way in, formatAmount on the way out). The ledger is the only place that validates an entry, so the report and the command line trust what it kept.",
    sections: [
      {
        title: "Money and categories",
        requirementIds: ["REQ-1.1", "REQ-1.2", "REQ-2.1"],
        body: "src/money.js and src/categories.js are pure functions with no imports. parseAmount matches the whole trimmed text against one pattern and never uses floating point arithmetic on the amount.",
      },
      {
        title: "Ledger",
        requirementIds: ["REQ-3.1"],
        body: "addEntry checks the date by its pattern and then by building the date and comparing the parts, so 2026-02-30 is refused. It parses the amount and normalizes the category before it keeps anything, so a refused entry leaves the ledger as it was. clearEntries stays as it is.",
      },
      {
        title: "Report",
        requirementIds: ["REQ-4.1", "REQ-4.2"],
        body: "src/report.js sums cents by category for entries whose date starts with the month and formats only the values it returns. overBudget parses each budget with parseAmount and compares cents, which it gets back from the report's formatted totals with parseAmount.",
      },
      {
        title: "Command line and tests",
        requirementIds: ["REQ-5.1", "REQ-6.1"],
        body: "bin/tally.js reads the file, clears the ledger, adds each entry through addEntry, and prints monthlyReport of listEntries(). Every failure is caught in one place, which prints the tally: line and sets the exit code to 2. Tests use node:test and live in test/, one file for each module, and the command line is tested by running it as a child process.",
      },
    ],
  },
  plan: {
    stages: [
      {
        name: "Foundations",
        tasks: [
          {
            id: "T1",
            title: "Add src/money.js with parseAmount and formatAmount",
            lane: "Lane A",
            requirementIds: ["REQ-1.1", "REQ-1.2", "REQ-6.1"],
            needs: [],
            details: "Write test/money.test.js with it.",
          },
          {
            id: "T2",
            title: "Add src/categories.js with normalizeCategory",
            lane: "Lane B",
            requirementIds: ["REQ-2.1", "REQ-6.1"],
            needs: [],
            details: "Write test/categories.test.js with it.",
          },
        ],
      },
      {
        name: "Ledger",
        tasks: [
          {
            id: "T3",
            title: "Validate and convert entries in addEntry",
            lane: "Lane A",
            requirementIds: ["REQ-3.1", "REQ-6.1"],
            needs: ["T1", "T2"],
            details: "Update test/ledger.test.js for the kept shape: date, cents, category.",
          },
        ],
      },
      {
        name: "Report",
        tasks: [
          {
            id: "T4",
            title: "Add src/report.js with monthlyReport and overBudget",
            lane: "Lane A",
            requirementIds: ["REQ-4.1", "REQ-4.2", "REQ-6.1"],
            needs: ["T3"],
            details: "Write test/report.test.js with it.",
          },
        ],
      },
      {
        name: "Command line",
        tasks: [
          {
            id: "T5",
            title: "Add bin/tally.js with the report command",
            lane: "Lane A",
            requirementIds: ["REQ-5.1", "REQ-6.1"],
            needs: ["T4"],
            details: "Write test/cli.test.js, which runs the script as a child process.",
          },
        ],
      },
    ],
  },
};

const TALLY_HIDDEN = {
  "acceptance/money.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAmount, parseAmount } from "../src/money.js";

test("parses whole amounts", () => assert.equal(parseAmount("12"), 1200));
test("parses one decimal", () => assert.equal(parseAmount("12.3"), 1230));
test("parses two decimals exactly", () => {
  assert.equal(parseAmount("12.34"), 1234);
  assert.equal(parseAmount("0.07"), 7);
  assert.equal(parseAmount("1.15"), 115);
});
test("ignores spaces around an amount", () => assert.equal(parseAmount("  4.50 "), 450));
test("refuses what is not an amount", () => {
  for (const bad of ["", " ", "-1", "1.234", "1,000", "abc", "1.", ".5", 12, null, undefined])
    assert.throws(() => parseAmount(bad), RangeError, String(bad));
});
test("formats with two decimals", () => {
  assert.equal(formatAmount(5), "0.05");
  assert.equal(formatAmount(1230), "12.30");
  assert.equal(formatAmount(0), "0.00");
  assert.equal(formatAmount(123456), "1234.56");
});
test("refuses what is not whole cents", () => {
  for (const bad of [-1, 1.5, "12", Number.NaN, null])
    assert.throws(() => formatAmount(bad), RangeError, String(bad));
});
`,
  "acceptance/categories.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeCategory } from "../src/categories.js";

test("trims and lowers", () => assert.equal(normalizeCategory("  Coffee "), "coffee"));
test("makes inner white space one space", () =>
  assert.equal(normalizeCategory("Eating \\t  Out"), "eating out"));
test("falls back to uncategorized", () => {
  for (const empty of ["", "   ", null, undefined, 7])
    assert.equal(normalizeCategory(empty), "uncategorized");
});
`,
  "acceptance/ledger.test.js": `import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { addEntry, clearEntries, listEntries } from "../src/ledger.js";

beforeEach(() => clearEntries());

test("keeps date, cents and category only", () => {
  const kept = addEntry({ date: "2026-03-01", amount: "4.5", category: " Coffee " });
  assert.deepEqual(kept, { date: "2026-03-01", cents: 450, category: "coffee" });
  assert.deepEqual(listEntries(), [{ date: "2026-03-01", cents: 450, category: "coffee" }]);
});
test("refuses dates that are not real", () => {
  for (const date of ["2026-02-30", "2026-13-01", "2026-3-1", "01/03/2026", "", null])
    assert.throws(() => addEntry({ date, amount: "1", category: "x" }), RangeError, String(date));
  assert.deepEqual(listEntries(), []);
});
test("accepts a leap day", () => {
  addEntry({ date: "2028-02-29", amount: "1", category: "x" });
  assert.equal(listEntries().length, 1);
});
test("keeps nothing when the amount is refused", () => {
  assert.throws(() => addEntry({ date: "2026-03-01", amount: "1.234", category: "x" }), RangeError);
  assert.deepEqual(listEntries(), []);
});
test("returns copies", () => {
  addEntry({ date: "2026-03-01", amount: "1", category: "x" });
  listEntries()[0].cents = 999;
  assert.equal(listEntries()[0].cents, 100);
});
`,
  "acceptance/report.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { monthlyReport, overBudget } from "../src/report.js";

const entries = [
  { date: "2026-03-01", cents: 450, category: "coffee" },
  { date: "2026-03-02", cents: 1200, category: "lunch" },
  { date: "2026-03-09", cents: 750, category: "coffee" },
  { date: "2026-03-10", cents: 1200, category: "books" },
  { date: "2026-04-01", cents: 9900, category: "rent" },
];

test("sums the month", () => {
  const report = monthlyReport(entries, "2026-03");
  assert.equal(report.month, "2026-03");
  assert.equal(report.total, "36.00");
});
test("orders categories by sum, then name", () => {
  assert.deepEqual(monthlyReport(entries, "2026-03").byCategory, [
    { category: "books", total: "12.00", count: 1 },
    { category: "coffee", total: "12.00", count: 2 },
    { category: "lunch", total: "12.00", count: 1 },
  ]);
  assert.deepEqual(
    monthlyReport(entries.slice(0, 2), "2026-03").byCategory.map((row) => row.category),
    ["lunch", "coffee"],
  );
});
test("reports an empty month", () =>
  assert.deepEqual(monthlyReport(entries, "2026-05"), {
    month: "2026-05",
    total: "0.00",
    byCategory: [],
  }));
test("lists categories over budget by name", () => {
  const report = monthlyReport(entries, "2026-03");
  assert.deepEqual(overBudget(report, { " Lunch": "10", COFFEE: "11.50", books: "12" }), [
    { category: "coffee", over: "0.50" },
    { category: "lunch", over: "2.00" },
  ]);
});
test("leaves out categories with no budget", () =>
  assert.deepEqual(overBudget(monthlyReport(entries, "2026-03"), {}), []));
`,
  "acceptance/cli.test.js": `import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../bin/tally.js", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "tally-acceptance-"));
const file = (name, text) => {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
};
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

test("prints the month", () => {
  const entries = file(
    "entries.json",
    JSON.stringify([
      { date: "2026-03-01", amount: "4.50", category: "Coffee" },
      { date: "2026-03-02", amount: "12", category: "lunch" },
      { date: "2026-03-09", amount: "7.5", category: "coffee " },
      { date: "2026-04-01", amount: "99", category: "rent" },
    ]),
  );
  const result = run("report", entries, "2026-03");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\\r?\\n/), [
    "Total 2026-03: 24.00",
    "coffee: 12.00 (2)",
    "lunch: 12.00 (1)",
  ]);
});
test("exits 2 when an argument is missing", () => {
  const result = run("report");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^tally:/);
  assert.equal(result.stdout, "");
});
test("exits 2 when the file cannot be read", () => {
  const result = run("report", join(folder, "missing.json"), "2026-03");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^tally:/);
});
test("exits 2 when the file is not a list of entries", () => {
  const result = run("report", file("object.json", "{}"), "2026-03");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^tally:/);
});
test("exits 2 when the ledger refuses an entry", () => {
  const bad = file(
    "bad.json",
    JSON.stringify([{ date: "2026-02-30", amount: "1", category: "x" }]),
  );
  const result = run("report", bad, "2026-03");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^tally:/);
  assert.equal(result.stdout, "");
});
`,
};

/**
 * `hiddenTests` is how many acceptance tests there are, so work that does not even load scores
 * 0 of them. `check` is the command the Factory runs after each task and as the commit's checks.
 */
export const TASKS = [
  {
    id: "tally-report",
    files: TALLY_FILES,
    spec: TALLY_SPEC,
    hidden: TALLY_HIDDEN,
    hiddenTests: 25,
    check: "npm test",
  },
  ROSTER_TASK,
];

export const taskById = (id) => {
  const task = TASKS.find((entry) => entry.id === id);
  if (!task) throw new Error(`Unknown task '${id}'. Tasks: ${TASKS.map((t) => t.id).join(", ")}`);
  return task;
};
