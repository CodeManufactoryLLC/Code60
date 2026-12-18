/** Work that meets the roster spec, to prove its hidden tests can all pass. */
export const ROSTER_REFERENCE = {
  "src/time.js": String.raw`const refuse = (what) => {
  throw new RangeError(what);
};
export function parseTime(text) {
  const match = typeof text === "string" ? /^(\d\d):(\d\d)$/.exec(text) : null;
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) refuse("not a time of day");
  return Number(match[1]) * 60 + Number(match[2]);
}
export function formatDuration(minutes) {
  if (!Number.isInteger(minutes) || minutes < 0) refuse("not a duration");
  return Math.floor(minutes / 60) + "h " + String(minutes % 60).padStart(2, "0") + "m";
}
export function dayNumber(date) {
  const match = typeof date === "string" ? /^(\d{4})-(\d\d)-(\d\d)$/.exec(date) : null;
  if (!match) refuse("not a date");
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const built = new Date(Date.UTC(year, month - 1, day));
  if (built.getUTCFullYear() !== year || built.getUTCMonth() !== month - 1 || built.getUTCDate() !== day)
    refuse("not a date");
  return built.getTime() / 86_400_000;
}
export function isoWeek(date) {
  const day = dayNumber(date);
  const thursday = day - ((day + 3) % 7) + 3;
  const year = new Date(thursday * 86_400_000).getUTCFullYear();
  const week = Math.floor((thursday - Date.UTC(year, 0, 1) / 86_400_000) / 7) + 1;
  return year + "-W" + String(week).padStart(2, "0");
}
`,
  "src/shifts.js": `import { dayNumber, parseTime } from "./time.js";

export function makeShift(input) {
  const { id, date, start, end, role } = input ?? {};
  if (typeof id !== "string" || !id.trim()) throw new RangeError("a shift needs an id");
  const from = parseTime(start);
  const to = parseTime(end);
  const name = typeof role === "string" ? role.trim().toLowerCase() : "";
  if (!name) throw new RangeError("a shift needs a role");
  if (from === to) throw new RangeError("a shift needs a length");
  const startAt = dayNumber(date) * 1440 + from;
  const minutes = (to > from ? to : to + 1440) - from;
  if (minutes > 720) throw new RangeError("a shift is twelve hours at most");
  return { id, date, role: name, startAt, endAt: startAt + minutes, minutes };
}
export const overlaps = (a, b) => a.startAt < b.endAt && b.startAt < a.endAt;
export function restBetween(a, b) {
  if (overlaps(a, b)) return 0;
  return a.endAt <= b.startAt ? b.startAt - a.endAt : a.startAt - b.endAt;
}
`,
  "src/rules.js": `import { overlaps, restBetween } from "./shifts.js";
import { isoWeek } from "./time.js";

export function canAssign(person, shift, assigned) {
  const no = (reason) => ({ ok: false, reason });
  if (!person.roles.includes(shift.role)) return no("role");
  if (assigned.some((other) => overlaps(shift, other))) return no("overlap");
  if (assigned.some((other) => restBetween(shift, other) < 660)) return no("rest");
  const week = isoWeek(shift.date);
  const minutes = assigned
    .filter((other) => isoWeek(other.date) === week)
    .reduce((sum, other) => sum + other.minutes, shift.minutes);
  return minutes > person.maxWeeklyMinutes ? no("hours") : { ok: true };
}
`,
  "src/store.js": `import { canAssign } from "./rules.js";
import { makeShift } from "./shifts.js";

const people = new Map();
const shifts = new Map();
const fail = (code, message, more = {}) => Object.assign(new Error(message), { code, ...more });
const copyPerson = (person) => ({ ...person, roles: [...person.roles] });

export function addPerson({ id, name, roles = [], maxWeeklyMinutes = 2400 }) {
  if (people.has(id)) throw fail("DUPLICATE", "that person is already kept");
  const names = roles.map((role) => String(role).trim().toLowerCase()).filter(Boolean);
  const person = { id, name, roles: [...new Set(names)].sort(), maxWeeklyMinutes };
  people.set(id, person);
  return copyPerson(person);
}
export function addShift(input) {
  const shift = { ...makeShift(input), assignee: null };
  if (shifts.has(shift.id)) throw fail("DUPLICATE", "that shift is already kept");
  shifts.set(shift.id, shift);
  return { ...shift };
}
export const listPeople = () =>
  [...people.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map(copyPerson);
export const listShifts = () =>
  [...shifts.values()]
    .sort((a, b) => a.startAt - b.startAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((shift) => ({ ...shift }));
export function reset() {
  people.clear();
  shifts.clear();
}
const kept = (map, id) => {
  const found = map.get(id);
  if (!found) throw fail("NOT_FOUND", "nothing is kept as " + id);
  return found;
};
const others = (personId, without) =>
  [...shifts.values()].filter((shift) => shift.assignee === personId && shift.id !== without);
const check = (personId, shift, without) => {
  const verdict = canAssign(kept(people, personId), shift, others(personId, without));
  if (!verdict.ok) throw fail("RULE", "the " + verdict.reason + " rule refuses it", { reason: verdict.reason });
};
export function assign(shiftId, personId) {
  const shift = kept(shifts, shiftId);
  kept(people, personId);
  if (shift.assignee !== null) throw fail("TAKEN", "that shift is taken");
  check(personId, shift, shiftId);
  shift.assignee = personId;
  return { ...shift };
}
export function unassign(shiftId) {
  const shift = kept(shifts, shiftId);
  shift.assignee = null;
  return { ...shift };
}
export function swap(shiftIdA, shiftIdB) {
  const a = kept(shifts, shiftIdA);
  const b = kept(shifts, shiftIdB);
  if (a === b || a.assignee === null || b.assignee === null || a.assignee === b.assignee)
    throw fail("INVALID", "a swap is between two people's shifts");
  check(a.assignee, b, a.id);
  check(b.assignee, a, b.id);
  [a.assignee, b.assignee] = [b.assignee, a.assignee];
}
`,
  "src/autofill.js": `import { canAssign } from "./rules.js";
import { assign, listPeople, listShifts } from "./store.js";
import { isoWeek } from "./time.js";

export function autoAssign() {
  const assigned = [];
  const unfilled = [];
  for (const open of listShifts().filter((shift) => shift.assignee === null)) {
    const week = isoWeek(open.date);
    const now = listShifts();
    const reasons = {};
    const able = [];
    for (const person of listPeople()) {
      const theirs = now.filter((shift) => shift.assignee === person.id);
      const verdict = canAssign(person, open, theirs);
      if (!verdict.ok) {
        reasons[person.id] = verdict.reason;
        continue;
      }
      const sum = (list) => list.reduce((total, shift) => total + shift.minutes, 0);
      able.push({
        id: person.id,
        week: sum(theirs.filter((shift) => isoWeek(shift.date) === week)),
        all: sum(theirs),
      });
    }
    if (!able.length) {
      unfilled.push({ shiftId: open.id, reasons });
      continue;
    }
    able.sort((a, b) => a.week - b.week || a.all - b.all || (a.id < b.id ? -1 : 1));
    assign(open.id, able[0].id);
    assigned.push({ shiftId: open.id, personId: able[0].id });
  }
  return { assigned, unfilled };
}
`,
  "src/report.js": String.raw`import { listPeople, listShifts } from "./store.js";
import { formatDuration, isoWeek } from "./time.js";

export function weeklyReport(week) {
  if (typeof week !== "string" || !/^\d{4}-W\d\d$/.test(week)) throw new RangeError("not a week");
  const inWeek = listShifts().filter((shift) => isoWeek(shift.date) === week);
  const people = listPeople().map(({ id, name }) => {
    const theirs = inWeek.filter((shift) => shift.assignee === id);
    const minutes = theirs.reduce((sum, shift) => sum + shift.minutes, 0);
    return { id, name, minutes, hours: formatDuration(minutes), shifts: theirs.length };
  });
  people.sort((a, b) => b.minutes - a.minutes || (a.id < b.id ? -1 : 1));
  return {
    week,
    people,
    unfilled: inWeek.filter((shift) => shift.assignee === null).map((shift) => shift.id),
  };
}
`,
  "src/csv.js": String.raw`import { makeShift } from "./shifts.js";
import { addShift, listShifts } from "./store.js";

export function parseCsv(text) {
  if (typeof text !== "string") throw new RangeError("not text");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let started = false;
  const endRow = () => {
    if (started || field !== "" || row.length) rows.push([...row, field]);
    row = [];
    field = "";
    started = false;
  };
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[at + 1] === '"') {
        field += '"';
        at++;
      } else quoted = false;
    } else if (char === '"' && field === "") {
      quoted = true;
      started = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
      started = true;
    } else if (char === "\n") endRow();
    else if (char !== "\r" || text[at + 1] !== "\n") field += char;
  }
  if (quoted) throw new RangeError("a quoted field is never closed");
  endRow();
  return rows;
}
const COLUMNS = ["date", "end", "id", "role", "start"];
export function importShifts(text) {
  const [header = [], ...rows] = parseCsv(text);
  const names = header.map((name) => name.trim());
  if ([...names].sort().join() !== COLUMNS.join()) throw new RangeError("the header is not the five columns");
  const seen = new Set(listShifts().map((shift) => shift.id));
  const inputs = rows.map((row, index) => {
    const refuse = (why) => {
      throw new RangeError("row " + (index + 1) + ": " + why);
    };
    if (row.length !== names.length) refuse("wrong number of fields");
    const input = Object.fromEntries(names.map((name, column) => [name, row[column].trim()]));
    try {
      makeShift(input);
    } catch (error) {
      refuse(error.message);
    }
    if (seen.has(input.id)) refuse("that id is already used");
    seen.add(input.id);
    return input;
  });
  for (const input of inputs) addShift(input);
  return inputs.length;
}
`,
  "bin/roster.js": String.raw`#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { autoAssign } from "../src/autofill.js";
import { importShifts } from "../src/csv.js";
import { weeklyReport } from "../src/report.js";
import { addPerson, reset } from "../src/store.js";

try {
  const [command, peopleFile, shiftsFile, week] = process.argv.slice(2);
  if (command !== "plan" || !peopleFile || !shiftsFile || !week) throw new Error("usage: plan <people.json> <shifts.csv> <week>");
  const people = JSON.parse(readFileSync(peopleFile, "utf8"));
  if (!Array.isArray(people)) throw new Error("the people file is not a list");
  const shifts = readFileSync(shiftsFile, "utf8");
  weeklyReport(week);
  reset();
  for (const person of people) addPerson(person);
  importShifts(shifts);
  autoAssign();
  const report = weeklyReport(week);
  const lines = ["Week " + report.week];
  for (const person of report.people)
    lines.push(person.id + " " + person.name + ": " + person.hours + " (" + person.shifts + ")");
  lines.push("Unfilled: " + (report.unfilled.join(", ") || "none"));
  console.log(lines.join("\n"));
} catch (error) {
  console.error("roster: " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}
`,
  "test/store.test.js": `import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { addPerson, listPeople, reset } from "../src/store.js";

beforeEach(() => reset());

test("lists the people it was given", () => {
  addPerson({ id: "bo", name: "Bo" });
  addPerson({ id: "ana", name: "Ana" });
  assert.deepEqual(
    listPeople().map((person) => person.id),
    ["ana", "bo"],
  );
});
`,
};
