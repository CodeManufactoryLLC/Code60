// The Factory benchmark's harder task: a shift roster whose rules interact (overnight shifts, rest
// between shifts, weekly hours by ISO week, swaps that change nothing when refused, a planner with
// tie breaks). One turn of an agent tends to miss some of them. See factory-benchmark-tasks.mjs.

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

const FILES = {
  "package.json": json({
    name: "roster",
    version: "1.0.0",
    private: true,
    type: "module",
    scripts: { test: "node --test" },
  }),
  "README.md": `# Roster

A small shift roster with no dependencies. It needs Node.js 22 or later.

- \`src/store.js\` keeps people and shifts in memory.
- \`npm test\` runs every test under \`test/\` with Node's own test runner.
`,
  "src/store.js": `const people = [];
const shifts = [];

/** Keeps a person and returns it. */
export function addPerson(person) {
  people.push(person);
  return person;
}

/** Keeps a shift and returns it. */
export function addShift(shift) {
  shifts.push(shift);
  return shift;
}

/** Every person. */
export function listPeople() {
  return people.map((person) => ({ ...person }));
}

/** Every shift. */
export function listShifts() {
  return shifts.map((shift) => ({ ...shift }));
}

/** Forgets everything. */
export function reset() {
  people.length = 0;
  shifts.length = 0;
}
`,
  "test/store.test.js": `import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { addPerson, listPeople, reset } from "../src/store.js";

beforeEach(() => reset());

test("lists the people it was given", () => {
  addPerson({ id: "ana", name: "Ana" });
  addPerson({ id: "bo", name: "Bo" });
  assert.deepEqual(
    listPeople().map((person) => person.id),
    ["ana", "bo"],
  );
});
`,
};

const SPEC = {
  title: "Plan a week of shifts under the working rules",
  intent:
    "Roster only keeps people and shifts as they are given. Planners want it to refuse assignments that break the working rules (the right role, no overlap, eleven hours of rest, a weekly limit), to fill open shifts fairly, and to print a week's plan from a file of people and a file of shifts.",
  requirements: [
    {
      id: "REQ-1.1",
      title: "Parse a time of day",
      section: "Time",
      text: 'When parseTime(text), exported from src/time.js, is given a string of exactly two digits, a colon and two digits naming a real time of day ("00:00" to "23:59"), the module shall return the minutes since midnight (570 for "09:30"). If the input is anything else ("9:30", "24:00", "12:60", not a string), then it shall throw a RangeError.',
    },
    {
      id: "REQ-1.2",
      title: "Format a duration",
      section: "Time",
      text: 'When formatDuration(minutes), exported from src/time.js, is given a whole number of minutes that is zero or more, the module shall return "<hours>h <minutes>m" with the minutes as two digits and the hours not limited to a day (450 gives "7h 30m", 5 gives "0h 05m", 1500 gives "25h 00m"). If the input is anything else, then it shall throw a RangeError.',
    },
    {
      id: "REQ-1.3",
      title: "Name the ISO week of a date",
      section: "Time",
      text: 'When isoWeek(date), exported from src/time.js, is given a real calendar date written YYYY-MM-DD, the module shall return its ISO 8601 week as "YYYY-Www", where weeks start on Monday and a week belongs to the year of its Thursday ("2026-03-02" gives "2026-W10", "2027-01-01" gives "2026-W53", "2024-12-30" gives "2025-W01"). If the input is not such a date (2026-02-30 is not one), then it shall throw a RangeError.',
    },
    {
      id: "REQ-2.1",
      title: "Make a shift",
      section: "Shifts",
      dependsOn: ["REQ-1.1", "REQ-1.3"],
      text: "When makeShift({ id, date, start, end, role }), exported from src/shifts.js, is called, the module shall return an object with exactly the keys id, date, role, startAt, endAt and minutes. startAt and endAt are whole minutes on one timeline shared by every date, so the same time on the next date is 1440 more. An end at or before the start means the shift ends on the next date (22:00 to 06:00 is 480 minutes). minutes is endAt minus startAt. role is trimmed and in lower case. If the start equals the end, the shift is longer than 720 minutes, the role is empty, the id is not a non-empty string, or the date or a time is refused by src/time.js, then it shall throw a RangeError.",
    },
    {
      id: "REQ-2.2",
      title: "Compare two shifts",
      section: "Shifts",
      dependsOn: ["REQ-2.1"],
      text: "When overlaps(a, b), exported from src/shifts.js, is given two made shifts, the module shall return true only when they share at least one minute, so a shift that starts when another ends does not overlap it. When restBetween(a, b) is given two made shifts in either order, it shall return the minutes from the end of the earlier to the start of the later, and 0 when they overlap.",
    },
    {
      id: "REQ-3.1",
      title: "Keep people",
      section: "Store",
      text: 'When addPerson({ id, name, roles, maxWeeklyMinutes }) in src/store.js is called, the store shall keep and return an object with exactly those four keys, where roles is the given list trimmed, in lower case, without empty names or repeats, in alphabetical order (no list gives an empty one), and maxWeeklyMinutes is 2400 when not given. If a person with that id is already kept, then it shall throw an Error whose code property is "DUPLICATE". listPeople() shall return copies ordered by id, so changing a returned person or its roles changes nothing kept.',
    },
    {
      id: "REQ-3.2",
      title: "Keep shifts",
      section: "Store",
      dependsOn: ["REQ-2.1"],
      text: 'When addShift(input) in src/store.js is called, the store shall make the shift with makeShift(input), keep it with one more key, assignee, set to null, and return a copy. If makeShift refuses the input, then the store shall let that RangeError through and keep nothing. If a shift with that id is already kept, then it shall throw an Error whose code is "DUPLICATE". listShifts() shall return copies ordered by startAt and then by id. reset() shall forget every person and shift.',
    },
    {
      id: "REQ-4.1",
      title: "Check an assignment against the rules",
      section: "Rules",
      dependsOn: ["REQ-2.2", "REQ-1.3"],
      text: 'When canAssign(person, shift, assigned), exported from src/rules.js, is given a kept person, a shift, and the other shifts that person already works, the module shall return { ok: true } when every rule holds, and otherwise { ok: false, reason } naming the first rule that fails, checked in this order: "role" (the person\'s roles do not include the shift\'s role), "overlap" (the shift overlaps one of the others), "rest" (fewer than 660 minutes of rest between the shift and one of the others, before or after it), "hours" (the minutes of the shift, plus those of the others whose date is in the same ISO week as the shift\'s date, are more than the person\'s maxWeeklyMinutes). A shift counts in full in the week of its date, also when it ends on the next date.',
    },
    {
      id: "REQ-4.2",
      title: "Assign and unassign",
      section: "Rules",
      dependsOn: ["REQ-4.1", "REQ-3.1", "REQ-3.2"],
      text: 'When assign(shiftId, personId) in src/store.js is called, the store shall set the shift\'s assignee to the person\'s id and return a copy of the shift. If the shift or the person is not kept, then it shall throw an Error whose code is "NOT_FOUND". If the shift already has an assignee, then it shall throw an Error whose code is "TAKEN". If canAssign refuses, then it shall throw an Error whose code is "RULE" and whose reason property is the rule\'s name, and change nothing. When unassign(shiftId) is called, the store shall set the assignee to null and return a copy, or throw "NOT_FOUND".',
    },
    {
      id: "REQ-5.1",
      title: "Swap two shifts",
      section: "Rules",
      dependsOn: ["REQ-4.2"],
      text: 'When swap(shiftIdA, shiftIdB) in src/store.js is called for two kept shifts that are assigned to two different people, the store shall give each person the other\'s shift. Each person is checked with canAssign against the shifts they keep, which leaves out the one they give away; the holder of the first shift is checked first. If either check refuses, then the store shall throw an Error whose code is "RULE" with that reason and change neither shift. If a shift is not kept, then it shall throw "NOT_FOUND". If the two ids are the same, a shift has no assignee, or both have the same assignee, then it shall throw an Error whose code is "INVALID".',
    },
    {
      id: "REQ-6.1",
      title: "Fill the open shifts",
      section: "Planning",
      dependsOn: ["REQ-4.2"],
      text: "When autoAssign(), exported from src/autofill.js, is called, the module shall take each shift with no assignee in listShifts() order and assign it to the person canAssign accepts who has the fewest assigned minutes in the ISO week of the shift's date, then the fewest assigned minutes in all, then the first id in alphabetical order. Assignments made earlier in the same call count. It shall return { assigned, unfilled }: assigned is a list of { shiftId, personId } in the order made, and unfilled is a list of { shiftId, reasons } for each shift nobody could take, where reasons maps every person's id to the rule that refused them. Shifts that already have an assignee are left as they are.",
    },
    {
      id: "REQ-7.1",
      title: "Report a week",
      section: "Planning",
      dependsOn: ["REQ-4.2", "REQ-1.2", "REQ-1.3"],
      text: 'When weeklyReport(week), exported from src/report.js, is given a week written "YYYY-Www", the module shall return { week, people, unfilled } from the store. people has one { id, name, minutes, hours, shifts } for every kept person, also those with no shifts, counting the shifts assigned to them whose date is in that week: minutes is their sum, hours is formatDuration(minutes), shifts is how many. It is ordered by the most minutes first and then by id. unfilled is the ids of the shifts dated in that week with no assignee, in listShifts() order. If the week is not written that way, then it shall throw a RangeError.',
    },
    {
      id: "REQ-8.1",
      title: "Read CSV text",
      section: "Import",
      text: "When parseCsv(text), exported from src/csv.js, is given text, the module shall return its rows as lists of strings. Fields are separated by commas and rows by a line feed or a carriage return and line feed. A field in double quotes may hold commas, line breaks, and a double quote written twice. A line with nothing on it is skipped, and a line break at the end adds no row. If a quoted field is never closed, then it shall throw a RangeError.",
    },
    {
      id: "REQ-8.2",
      title: "Import shifts",
      section: "Import",
      dependsOn: ["REQ-8.1", "REQ-3.2"],
      text: 'When importShifts(text), exported from src/csv.js, is given CSV text whose first row names the columns id, date, start, end and role in any order, the module shall add one shift for each following row through addShift, with each value trimmed, and return how many it added. If the first row does not name exactly those columns, then it shall throw a RangeError. If a row has the wrong number of fields, is refused by makeShift, or repeats an id of the file or of the store, then it shall throw a RangeError whose message contains "row <n>", counting the rows after the first from 1, and the store shall be left exactly as it was before the call.',
    },
    {
      id: "REQ-9.1",
      title: "Print a week's plan",
      section: "Command line",
      dependsOn: ["REQ-6.1", "REQ-7.1", "REQ-8.2"],
      text: 'When "node bin/roster.js plan <people.json> <shifts.csv> <week>" is run, where the first file holds a JSON list of people as addPerson takes them, the program shall start from an empty store, add the people, import the shifts, call autoAssign, and print the weekly report: "Week <week>", then one line "<id> <name>: <hours> (<shifts>)" for each person in report order, then "Unfilled: " followed by the unfilled ids separated by ", ", or by "none". It shall exit with code 0. If an argument is missing, a file cannot be read or is refused, or the week is refused, then it shall print one line starting "roster:" to standard error, print nothing to standard output, and exit with code 2.',
    },
    {
      id: "REQ-10.1",
      title: "Keep the tests passing",
      section: "Tests",
      text: "When npm test is run after the change, every test under test/ shall pass, and each new module shall have tests there. The project shall still have no dependencies.",
    },
  ],
  design: {
    summary:
      "Small ES modules, each with one job, and one script. Time is whole minutes on one timeline, so an overnight shift needs no special case after makeShift. The rules are one pure function; the store is the only place that changes an assignee, and it asks the rules first. Planning and reporting read the store and never reach into its data.",
    sections: [
      {
        title: "Time and shifts",
        requirementIds: ["REQ-1.1", "REQ-1.2", "REQ-1.3", "REQ-2.1", "REQ-2.2"],
        body: "src/time.js has no imports. It checks a date by its pattern and then by building it in UTC and comparing the parts, and counts days from 1970-01-01, which was a Thursday, so no local time zone is involved. isoWeek finds the Thursday of the date's week and counts weeks from the first day of that Thursday's year. src/shifts.js builds startAt as the day count times 1440 plus the start, and adds 1440 to the end when it is at or before the start.",
      },
      {
        title: "Store",
        requirementIds: ["REQ-3.1", "REQ-3.2"],
        body: "src/store.js keeps people and shifts by id and hands out copies only, copying a person's roles too. Its errors are plain Error objects with a code property. The existing functions keep their names.",
      },
      {
        title: "Rules, assignment and swaps",
        requirementIds: ["REQ-4.1", "REQ-4.2", "REQ-5.1"],
        body: "src/rules.js exports canAssign and imports only src/shifts.js and src/time.js. The store collects the person's other shifts and calls it before it changes anything. swap runs both checks first, each against the shifts that person keeps without the one given away, and only then exchanges the two assignees, so a refused swap changes nothing.",
      },
      {
        title: "Planning",
        requirementIds: ["REQ-6.1", "REQ-7.1"],
        body: "src/autofill.js walks listShifts() and, for each open shift, asks canAssign for every person in listPeople() order, keeping the reasons. It ranks the accepted people by week minutes, total minutes and id from the store as it is at that moment, then calls assign. src/report.js sums from listShifts() and listPeople().",
      },
      {
        title: "Import, command line and tests",
        requirementIds: ["REQ-8.1", "REQ-8.2", "REQ-9.1", "REQ-10.1"],
        body: "parseCsv reads the text one character at a time with a flag for being inside quotes. importShifts makes every shift with makeShift and checks every id before it adds the first one, so a refused file adds nothing. bin/roster.js catches every failure in one place, which prints the roster: line and sets the exit code to 2. Tests use node:test and live in test/, one file for each module, and the command line is tested by running it as a child process.",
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
            title: "Add src/time.js with parseTime, formatDuration and isoWeek",
            lane: "Lane A",
            requirementIds: ["REQ-1.1", "REQ-1.2", "REQ-1.3", "REQ-10.1"],
            needs: [],
            details: "Write test/time.test.js with it, with the year edges of isoWeek.",
          },
          {
            id: "T2",
            title: "Add src/csv.js with parseCsv",
            lane: "Lane B",
            requirementIds: ["REQ-8.1", "REQ-10.1"],
            needs: [],
            details: "Write test/csv.test.js with it. importShifts comes in a later task.",
          },
        ],
      },
      {
        name: "Shifts",
        tasks: [
          {
            id: "T3",
            title: "Add src/shifts.js with makeShift, overlaps and restBetween",
            lane: "Lane A",
            requirementIds: ["REQ-2.1", "REQ-2.2", "REQ-10.1"],
            needs: ["T1"],
            details: "Write test/shifts.test.js with it, with overnight shifts.",
          },
        ],
      },
      {
        name: "Store",
        tasks: [
          {
            id: "T4",
            title: "Normalize people and make shifts in src/store.js",
            lane: "Lane A",
            requirementIds: ["REQ-3.1", "REQ-3.2", "REQ-10.1"],
            needs: ["T3"],
            details: "Update test/store.test.js for the kept shapes, the order and the copies.",
          },
        ],
      },
      {
        name: "Rules",
        tasks: [
          {
            id: "T5",
            title: "Add src/rules.js with canAssign, and assign, unassign and swap in the store",
            lane: "Lane A",
            requirementIds: ["REQ-4.1", "REQ-4.2", "REQ-5.1", "REQ-10.1"],
            needs: ["T4"],
            details:
              "Write test/rules.test.js, and add the assignment and swap tests to test/store.test.js.",
          },
        ],
      },
      {
        name: "Planning and import",
        tasks: [
          {
            id: "T6",
            title: "Add src/autofill.js with autoAssign",
            lane: "Lane A",
            requirementIds: ["REQ-6.1", "REQ-10.1"],
            needs: ["T5"],
            details: "Write test/autofill.test.js with it, with each tie break.",
          },
          {
            id: "T7",
            title: "Add src/report.js with weeklyReport",
            lane: "Lane B",
            requirementIds: ["REQ-7.1", "REQ-10.1"],
            needs: ["T5"],
            details: "Write test/report.test.js with it.",
          },
          {
            id: "T8",
            title: "Add importShifts to src/csv.js",
            lane: "Lane C",
            requirementIds: ["REQ-8.2", "REQ-10.1"],
            needs: ["T5"],
            details:
              "Add its tests to test/csv.test.js, with a refused file leaving the store as it was.",
          },
        ],
      },
      {
        name: "Command line",
        tasks: [
          {
            id: "T9",
            title: "Add bin/roster.js with the plan command",
            lane: "Lane A",
            requirementIds: ["REQ-9.1", "REQ-10.1"],
            needs: ["T6", "T7", "T8"],
            details: "Write test/cli.test.js, which runs the script as a child process.",
          },
        ],
      },
    ],
  },
};

const HIDDEN = {
  "acceptance/time.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDuration, isoWeek, parseTime } from "../src/time.js";

test("parses a time of day", () => assert.equal(parseTime("09:30"), 570));
test("parses the first and last minute", () => {
  assert.equal(parseTime("00:00"), 0);
  assert.equal(parseTime("23:59"), 1439);
});
test("refuses what is not a time of day", () => {
  for (const bad of ["9:30", "24:00", "12:60", "", " 09:30", "09:30:00", 930, null])
    assert.throws(() => parseTime(bad), RangeError);
});
test("formats a duration", () => {
  assert.equal(formatDuration(450), "7h 30m");
  assert.equal(formatDuration(5), "0h 05m");
  assert.equal(formatDuration(0), "0h 00m");
  assert.equal(formatDuration(1500), "25h 00m");
});
test("refuses what is not a duration", () => {
  for (const bad of [-1, 1.5, "60", null]) assert.throws(() => formatDuration(bad), RangeError);
});
test("names the week of a date, Monday to Sunday", () => {
  assert.equal(isoWeek("2026-03-02"), "2026-W10");
  assert.equal(isoWeek("2026-03-08"), "2026-W10");
  assert.equal(isoWeek("2026-03-09"), "2026-W11");
});
test("gives a week to the year of its Thursday", () => {
  assert.equal(isoWeek("2027-01-01"), "2026-W53");
  assert.equal(isoWeek("2024-12-30"), "2025-W01");
  assert.equal(isoWeek("2026-01-01"), "2026-W01");
});
test("refuses what is not a real date", () => {
  for (const bad of ["2026-02-30", "2026-3-2", "2026-13-01", "", 20260302])
    assert.throws(() => isoWeek(bad), RangeError);
});
`,
  "acceptance/shifts.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { makeShift, overlaps, restBetween } from "../src/shifts.js";

const shift = (id, date, start, end, role = "nurse") => makeShift({ id, date, start, end, role });

test("makes a day shift", () => {
  const made = shift("s1", "2026-03-02", "09:00", "17:00", "  Nurse ");
  assert.deepEqual(Object.keys(made).sort(), ["date", "endAt", "id", "minutes", "role", "startAt"]);
  assert.equal(made.id, "s1");
  assert.equal(made.date, "2026-03-02");
  assert.equal(made.role, "nurse");
  assert.equal(made.minutes, 480);
  assert.equal(made.endAt - made.startAt, 480);
});
test("puts every date on one timeline", () => {
  const monday = shift("s1", "2026-03-02", "09:00", "17:00");
  const tuesday = shift("s2", "2026-03-03", "09:00", "17:00");
  const nextMonth = shift("s3", "2026-04-01", "09:00", "17:00");
  assert.equal(tuesday.startAt - monday.startAt, 1440);
  assert.equal(nextMonth.startAt - monday.startAt, 30 * 1440);
});
test("ends an overnight shift on the next date", () => {
  const night = shift("s1", "2026-03-02", "22:00", "06:00");
  assert.equal(night.minutes, 480);
  assert.equal(night.endAt, night.startAt + 480);
  assert.equal(night.date, "2026-03-02");
});
test("allows a shift of exactly twelve hours", () => {
  assert.equal(shift("s1", "2026-03-02", "08:00", "20:00").minutes, 720);
  assert.equal(shift("s2", "2026-03-02", "20:00", "08:00").minutes, 720);
});
test("refuses a shift it cannot make", () => {
  assert.throws(() => shift("s1", "2026-03-02", "09:00", "09:00"), RangeError);
  assert.throws(() => shift("s1", "2026-03-02", "08:00", "20:01"), RangeError);
  assert.throws(() => shift("s1", "2026-03-02", "20:00", "09:00"), RangeError);
  assert.throws(() => shift("s1", "2026-03-02", "09:00", "17:00", "   "), RangeError);
  assert.throws(() => shift("s1", "2026-02-30", "09:00", "17:00"), RangeError);
  assert.throws(() => shift("s1", "2026-03-02", "9:00", "17:00"), RangeError);
  assert.throws(() => shift("", "2026-03-02", "09:00", "17:00"), RangeError);
});
test("finds shifts that share a minute, and not those that touch", () => {
  const morning = shift("s1", "2026-03-02", "09:00", "13:00");
  const noon = shift("s2", "2026-03-02", "12:59", "17:00");
  const afternoon = shift("s3", "2026-03-02", "13:00", "17:00");
  assert.equal(overlaps(morning, noon), true);
  assert.equal(overlaps(noon, morning), true);
  assert.equal(overlaps(morning, afternoon), false);
  assert.equal(overlaps(afternoon, morning), false);
});
test("finds an overnight shift overlapping the next morning", () => {
  const night = shift("s1", "2026-03-02", "22:00", "06:00");
  assert.equal(overlaps(night, shift("s2", "2026-03-03", "05:00", "09:00")), true);
  assert.equal(overlaps(night, shift("s3", "2026-03-03", "06:00", "09:00")), false);
  assert.equal(overlaps(night, shift("s4", "2026-03-02", "05:00", "09:00")), false);
});
test("measures the rest between two shifts in either order", () => {
  const night = shift("s1", "2026-03-02", "22:00", "06:00");
  const late = shift("s2", "2026-03-03", "16:30", "20:00");
  assert.equal(restBetween(night, late), 630);
  assert.equal(restBetween(late, night), 630);
  assert.equal(restBetween(night, shift("s3", "2026-03-03", "05:00", "09:00")), 0);
});
`,
  "acceptance/store.test.js": `import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { addPerson, addShift, listPeople, listShifts, reset } from "../src/store.js";

beforeEach(() => reset());
const day = (id, date, start = "09:00", end = "17:00", role = "nurse") => ({ id, date, start, end, role });

test("keeps a person with its roles in order", () => {
  const kept = addPerson({ id: "ana", name: "Ana", roles: [" Nurse", "nurse", "Doctor", " "] });
  assert.deepEqual(kept, { id: "ana", name: "Ana", roles: ["doctor", "nurse"], maxWeeklyMinutes: 2400 });
  assert.deepEqual(addPerson({ id: "bo", name: "Bo", maxWeeklyMinutes: 600 }), {
    id: "bo",
    name: "Bo",
    roles: [],
    maxWeeklyMinutes: 600,
  });
});
test("refuses a second person with the same id", () => {
  addPerson({ id: "ana", name: "Ana" });
  assert.throws(() => addPerson({ id: "ana", name: "Other" }), (error) => error.code === "DUPLICATE");
  assert.equal(listPeople().length, 1);
});
test("lists people by id, as copies", () => {
  addPerson({ id: "bo", name: "Bo", roles: ["nurse"] });
  addPerson({ id: "ana", name: "Ana", roles: ["nurse"] });
  const listed = listPeople();
  assert.deepEqual(listed.map((person) => person.id), ["ana", "bo"]);
  listed[0].name = "Changed";
  listed[0].roles.push("doctor");
  assert.deepEqual(listPeople()[0], { id: "ana", name: "Ana", roles: ["nurse"], maxWeeklyMinutes: 2400 });
});
test("keeps a made shift with no assignee", () => {
  const kept = addShift(day("s1", "2026-03-02", "22:00", "06:00", " Nurse"));
  assert.equal(kept.assignee, null);
  assert.equal(kept.minutes, 480);
  assert.equal(kept.role, "nurse");
  assert.deepEqual(listShifts(), [kept]);
});
test("lists shifts by start and then by id, as copies", () => {
  addShift(day("s3", "2026-03-03"));
  addShift(day("s2", "2026-03-02"));
  addShift(day("s1", "2026-03-02"));
  addShift(day("s4", "2026-03-02", "07:00", "09:00"));
  const listed = listShifts();
  assert.deepEqual(listed.map((shift) => shift.id), ["s4", "s1", "s2", "s3"]);
  listed[0].assignee = "ana";
  assert.equal(listShifts()[0].assignee, null);
});
test("refuses a repeated or impossible shift and keeps nothing of it", () => {
  addShift(day("s1", "2026-03-02"));
  assert.throws(() => addShift(day("s1", "2026-03-03")), (error) => error.code === "DUPLICATE");
  assert.throws(() => addShift(day("s2", "2026-02-30")), RangeError);
  assert.throws(() => addShift(day("s3", "2026-03-02", "09:00", "09:00")), RangeError);
  assert.deepEqual(listShifts().map((shift) => shift.date), ["2026-03-02"]);
});
test("forgets everything on reset", () => {
  addPerson({ id: "ana", name: "Ana" });
  addShift(day("s1", "2026-03-02"));
  reset();
  assert.deepEqual(listPeople(), []);
  assert.deepEqual(listShifts(), []);
});
`,
  "acceptance/rules.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { canAssign } from "../src/rules.js";
import { makeShift } from "../src/shifts.js";

const nurse = { id: "ana", name: "Ana", roles: ["nurse"], maxWeeklyMinutes: 2400 };
const shift = (id, date, start, end, role = "nurse") => makeShift({ id, date, start, end, role });

test("accepts a shift that breaks no rule", () => {
  const monday = shift("s1", "2026-03-02", "09:00", "17:00");
  assert.deepEqual(canAssign(nurse, shift("s2", "2026-03-03", "09:00", "17:00"), [monday]), { ok: true });
  assert.deepEqual(canAssign(nurse, monday, []), { ok: true });
});
test("refuses a role the person does not have", () => {
  const surgery = shift("s1", "2026-03-02", "09:00", "17:00", "surgeon");
  assert.deepEqual(canAssign(nurse, surgery, []), { ok: false, reason: "role" });
});
test("refuses an overlap", () => {
  const morning = shift("s1", "2026-03-02", "09:00", "13:00");
  const noon = shift("s2", "2026-03-02", "12:00", "16:00");
  assert.deepEqual(canAssign(nurse, noon, [morning]), { ok: false, reason: "overlap" });
});
test("needs eleven hours of rest after a shift", () => {
  const monday = shift("s1", "2026-03-02", "08:00", "16:00");
  assert.deepEqual(canAssign(nurse, shift("s2", "2026-03-03", "02:59", "08:00"), [monday]), {
    ok: false,
    reason: "rest",
  });
  assert.deepEqual(canAssign(nurse, shift("s3", "2026-03-03", "03:00", "08:00"), [monday]), { ok: true });
});
test("needs eleven hours of rest before a shift too", () => {
  const tuesday = shift("s1", "2026-03-03", "09:00", "17:00");
  assert.deepEqual(canAssign(nurse, shift("s2", "2026-03-02", "15:00", "23:00"), [tuesday]), {
    ok: false,
    reason: "rest",
  });
  const night = shift("s3", "2026-03-02", "22:00", "06:00");
  assert.deepEqual(canAssign(nurse, shift("s4", "2026-03-03", "16:00", "20:00"), [night]), {
    ok: false,
    reason: "rest",
  });
});
test("holds the week to the person's limit", () => {
  const monday = shift("s1", "2026-03-02", "09:00", "17:00");
  const tuesday = shift("s2", "2026-03-03", "09:00", "17:00");
  assert.deepEqual(canAssign({ ...nurse, maxWeeklyMinutes: 960 }, tuesday, [monday]), { ok: true });
  assert.deepEqual(canAssign({ ...nurse, maxWeeklyMinutes: 959 }, tuesday, [monday]), {
    ok: false,
    reason: "hours",
  });
});
test("counts hours by ISO week, and names the first rule that fails", () => {
  const limited = { ...nurse, maxWeeklyMinutes: 480 };
  const sunday = shift("s1", "2026-03-08", "09:00", "17:00");
  assert.deepEqual(canAssign(limited, shift("s2", "2026-03-09", "09:00", "17:00"), [sunday]), { ok: true });
  assert.deepEqual(canAssign(limited, shift("s3", "2026-03-07", "06:00", "08:00"), [sunday]), {
    ok: false,
    reason: "hours",
  });
  const clash = shift("s4", "2026-03-08", "10:00", "12:00", "surgeon");
  assert.equal(canAssign(limited, clash, [sunday]).reason, "role");
  assert.equal(canAssign(limited, shift("s5", "2026-03-08", "10:00", "12:00"), [sunday]).reason, "overlap");
  assert.equal(canAssign(limited, shift("s6", "2026-03-08", "18:00", "20:00"), [sunday]).reason, "rest");
});
`,
  "acceptance/assign.test.js": `import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { addPerson, addShift, assign, listShifts, reset, swap, unassign } from "../src/store.js";

beforeEach(() => {
  reset();
  addPerson({ id: "ana", name: "Ana", roles: ["nurse"] });
  addPerson({ id: "bo", name: "Bo", roles: ["nurse"] });
});
const day = (id, date, start = "09:00", end = "17:00", role = "nurse") =>
  addShift({ id, date, start, end, role });
const holders = () => Object.fromEntries(listShifts().map((shift) => [shift.id, shift.assignee]));
const code = (expected) => (error) => error instanceof Error && error.code === expected;

test("assigns a shift and returns a copy", () => {
  day("s1", "2026-03-02");
  const assigned = assign("s1", "ana");
  assert.equal(assigned.assignee, "ana");
  assigned.assignee = "bo";
  assert.deepEqual(holders(), { s1: "ana" });
});
test("refuses a shift or a person it does not keep", () => {
  day("s1", "2026-03-02");
  assert.throws(() => assign("nope", "ana"), code("NOT_FOUND"));
  assert.throws(() => assign("s1", "nope"), code("NOT_FOUND"));
  assert.throws(() => unassign("nope"), code("NOT_FOUND"));
});
test("refuses a shift that is taken", () => {
  day("s1", "2026-03-02");
  assign("s1", "ana");
  assert.throws(() => assign("s1", "bo"), code("TAKEN"));
  assert.throws(() => assign("s1", "ana"), code("TAKEN"));
  assert.deepEqual(holders(), { s1: "ana" });
});
test("refuses an assignment that breaks a rule, with the reason", () => {
  day("s1", "2026-03-02");
  day("s2", "2026-03-02", "12:00", "20:00");
  day("s3", "2026-03-02", "09:00", "17:00", "surgeon");
  assign("s1", "ana");
  assert.throws(() => assign("s2", "ana"), (error) => error.code === "RULE" && error.reason === "overlap");
  assert.throws(() => assign("s3", "bo"), (error) => error.code === "RULE" && error.reason === "role");
  assert.deepEqual(holders(), { s1: "ana", s2: null, s3: null });
});
test("frees a shift for someone else", () => {
  day("s1", "2026-03-02");
  assign("s1", "ana");
  assert.equal(unassign("s1").assignee, null);
  assert.equal(assign("s1", "bo").assignee, "bo");
});
test("swaps two shifts at the same time, leaving out the one given away", () => {
  day("s1", "2026-03-02");
  day("s2", "2026-03-02");
  assign("s1", "ana");
  assign("s2", "bo");
  swap("s1", "s2");
  assert.deepEqual(holders(), { s1: "bo", s2: "ana" });
});
test("refuses a swap that breaks a rule and changes nothing", () => {
  day("s1", "2026-03-02");
  day("s2", "2026-03-03", "08:00", "12:00");
  day("s3", "2026-03-03");
  assign("s1", "ana");
  assign("s3", "ana");
  assign("s2", "bo");
  assert.throws(() => swap("s1", "s2"), (error) => error.code === "RULE" && error.reason === "overlap");
  assert.throws(() => swap("s2", "s1"), (error) => error.code === "RULE" && error.reason === "overlap");
  assert.deepEqual(holders(), { s1: "ana", s2: "bo", s3: "ana" });
});
test("refuses a swap that is not between two people", () => {
  day("s1", "2026-03-02");
  day("s2", "2026-03-04");
  day("s3", "2026-03-06");
  assign("s1", "ana");
  assign("s2", "ana");
  assert.throws(() => swap("s1", "s1"), code("INVALID"));
  assert.throws(() => swap("s1", "s2"), code("INVALID"));
  assert.throws(() => swap("s1", "s3"), code("INVALID"));
  assert.throws(() => swap("s1", "nope"), code("NOT_FOUND"));
  assert.deepEqual(holders(), { s1: "ana", s2: "ana", s3: null });
});
`,
  "acceptance/autofill.test.js": `import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { autoAssign } from "../src/autofill.js";
import { addPerson, addShift, assign, listShifts, reset } from "../src/store.js";

beforeEach(() => reset());
const day = (id, date, start = "09:00", end = "17:00", role = "nurse") =>
  addShift({ id, date, start, end, role });
const holders = () => Object.fromEntries(listShifts().map((shift) => [shift.id, shift.assignee]));

test("shares a week out by the fewest minutes, then by id", () => {
  addPerson({ id: "bo", name: "Bo", roles: ["nurse"] });
  addPerson({ id: "ana", name: "Ana", roles: ["nurse"] });
  day("s2", "2026-03-03");
  day("s1", "2026-03-02");
  day("s3", "2026-03-04", "09:00", "13:00");
  const result = autoAssign();
  assert.deepEqual(result, {
    assigned: [
      { shiftId: "s1", personId: "ana" },
      { shiftId: "s2", personId: "bo" },
      { shiftId: "s3", personId: "ana" },
    ],
    unfilled: [],
  });
  assert.deepEqual(holders(), { s1: "ana", s2: "bo", s3: "ana" });
});
test("breaks a tie on the week by the minutes in all", () => {
  addPerson({ id: "ana", name: "Ana", roles: ["nurse"] });
  addPerson({ id: "bo", name: "Bo", roles: ["nurse"] });
  day("p1", "2026-02-25");
  assign("p1", "ana");
  day("s1", "2026-03-02");
  assert.deepEqual(autoAssign().assigned, [{ shiftId: "s1", personId: "bo" }]);
});
test("gives a shift only to someone the rules accept", () => {
  addPerson({ id: "ana", name: "Ana", roles: ["nurse"] });
  addPerson({ id: "bo", name: "Bo", roles: ["nurse", "doctor"] });
  day("s1", "2026-03-02");
  assign("s1", "bo");
  day("s2", "2026-03-04", "09:00", "17:00", "doctor");
  assert.deepEqual(autoAssign().assigned, [{ shiftId: "s2", personId: "bo" }]);
});
test("reports a shift nobody can take, with each person's reason", () => {
  addPerson({ id: "ana", name: "Ana", roles: ["nurse"] });
  addPerson({ id: "bo", name: "Bo", roles: ["porter"] });
  day("s1", "2026-03-02", "22:00", "06:00");
  day("s2", "2026-03-03", "08:00", "16:00");
  assert.deepEqual(autoAssign(), {
    assigned: [{ shiftId: "s1", personId: "ana" }],
    unfilled: [{ shiftId: "s2", reasons: { ana: "rest", bo: "role" } }],
  });
  assert.deepEqual(holders(), { s1: "ana", s2: null });
});
test("stops at a person's weekly limit", () => {
  addPerson({ id: "ana", name: "Ana", roles: ["nurse"], maxWeeklyMinutes: 960 });
  day("s1", "2026-03-02");
  day("s2", "2026-03-04");
  day("s3", "2026-03-06");
  day("s4", "2026-03-09");
  const result = autoAssign();
  assert.deepEqual(result.assigned.map((entry) => entry.shiftId), ["s1", "s2", "s4"]);
  assert.deepEqual(result.unfilled, [{ shiftId: "s3", reasons: { ana: "hours" } }]);
});
test("leaves assigned shifts as they are", () => {
  addPerson({ id: "ana", name: "Ana", roles: ["nurse"] });
  addPerson({ id: "bo", name: "Bo", roles: ["nurse"] });
  day("s1", "2026-03-02");
  assign("s1", "bo");
  day("s2", "2026-03-03");
  assert.deepEqual(autoAssign(), { assigned: [{ shiftId: "s2", personId: "ana" }], unfilled: [] });
  assert.deepEqual(holders(), { s1: "bo", s2: "ana" });
  assert.deepEqual(autoAssign(), { assigned: [], unfilled: [] });
});
`,
  "acceptance/report.test.js": `import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { weeklyReport } from "../src/report.js";
import { addPerson, addShift, assign, reset } from "../src/store.js";

beforeEach(() => {
  reset();
  addPerson({ id: "cy", name: "Cy", roles: ["nurse"] });
  addPerson({ id: "bo", name: "Bo", roles: ["nurse"] });
  addPerson({ id: "ana", name: "Ana", roles: ["nurse"] });
});
const day = (id, date, start = "09:00", end = "17:00") =>
  addShift({ id, date, start, end, role: "nurse" });

test("totals each person's week, the most minutes first", () => {
  day("s1", "2026-03-02");
  day("s2", "2026-03-04", "09:00", "12:30");
  day("s3", "2026-03-03");
  assign("s1", "bo");
  assign("s2", "bo");
  assign("s3", "cy");
  assert.deepEqual(weeklyReport("2026-W10"), {
    week: "2026-W10",
    people: [
      { id: "bo", name: "Bo", minutes: 690, hours: "11h 30m", shifts: 2 },
      { id: "cy", name: "Cy", minutes: 480, hours: "8h 00m", shifts: 1 },
      { id: "ana", name: "Ana", minutes: 0, hours: "0h 00m", shifts: 0 },
    ],
    unfilled: [],
  });
});
test("orders people with the same minutes by id", () => {
  day("s1", "2026-03-02");
  day("s2", "2026-03-02");
  assign("s1", "cy");
  assign("s2", "ana");
  assert.deepEqual(
    weeklyReport("2026-W10").people.map((person) => person.id),
    ["ana", "cy", "bo"],
  );
});
test("counts only the shifts dated in the week", () => {
  day("s1", "2026-03-01", "22:00", "06:00");
  day("s2", "2026-03-08", "22:00", "06:00");
  day("s3", "2026-03-09");
  day("s5", "2026-03-06");
  day("s4", "2026-03-05");
  day("s6", "2026-03-10");
  assign("s1", "ana");
  assign("s2", "ana");
  assign("s3", "bo");
  const report = weeklyReport("2026-W10");
  assert.deepEqual(report.people[0], { id: "ana", name: "Ana", minutes: 480, hours: "8h 00m", shifts: 1 });
  assert.deepEqual(report.unfilled, ["s4", "s5"]);
  assert.deepEqual(weeklyReport("2026-W11").unfilled, ["s6"]);
});
test("refuses a week that is not written as one", () => {
  for (const bad of ["2026-10", "2026-W1", "W10", "", 202610])
    assert.throws(() => weeklyReport(bad), RangeError);
});
`,
  "acceptance/csv.test.js": String.raw`import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { importShifts, parseCsv } from "../src/csv.js";
import { addShift, listShifts, reset } from "../src/store.js";

beforeEach(() => reset());

test("reads plain rows", () => {
  assert.deepEqual(parseCsv("a,b,c\n1,2,3"), [
    ["a", "b", "c"],
    ["1", "2", "3"],
  ]);
  assert.deepEqual(parseCsv(""), []);
  assert.deepEqual(parseCsv("a,,c"), [["a", "", "c"]]);
});
test("reads quoted fields with commas and doubled quotes", () => {
  assert.deepEqual(parseCsv('id,note\ns1,"night, ward 3"\ns2,"the ""late"" one"'), [
    ["id", "note"],
    ["s1", "night, ward 3"],
    ["s2", 'the "late" one'],
  ]);
});
test("reads both kinds of line break and skips empty lines", () => {
  assert.deepEqual(parseCsv("a,b\r\n1,2\r\n\r\n3,4\r\n"), [
    ["a", "b"],
    ["1", "2"],
    ["3", "4"],
  ]);
  assert.deepEqual(parseCsv("a\n\n\nb\n"), [["a"], ["b"]]);
});
test("keeps a line break inside quotes", () => {
  assert.deepEqual(parseCsv('a,"one\ntwo",c\nd,e,f\n'), [
    ["a", "one\ntwo", "c"],
    ["d", "e", "f"],
  ]);
});
test("refuses a quote that is never closed", () => {
  assert.throws(() => parseCsv('a,"b\nc,d'), RangeError);
});
test("imports shifts whatever the order of the columns", () => {
  const text = "role,end,id,start,date\r\n Nurse ,17:00, s1 ,09:00,2026-03-02\r\ndoctor,06:00,s2,22:00,2026-03-02\r\n";
  assert.equal(importShifts(text), 2);
  assert.deepEqual(
    listShifts().map(({ id, role, minutes, assignee }) => ({ id, role, minutes, assignee })),
    [
      { id: "s1", role: "nurse", minutes: 480, assignee: null },
      { id: "s2", role: "doctor", minutes: 480, assignee: null },
    ],
  );
});
test("imports every row or none, naming the row it refused", () => {
  addShift({ id: "s0", date: "2026-03-01", start: "09:00", end: "17:00", role: "nurse" });
  const header = "id,date,start,end,role\n";
  const good = "s1,2026-03-02,09:00,17:00,nurse\n";
  assert.throws(() => importShifts(header + good + "s2,2026-02-30,09:00,17:00,nurse\n"), /row 2/);
  assert.throws(() => importShifts(header + good + "s3,2026-03-03,09:00,17:00,nurse\n" + good), /row 3/);
  assert.throws(() => importShifts(header + "s0,2026-03-02,09:00,17:00,nurse\n"), /row 1/);
  assert.throws(() => importShifts(header + good + "s4,2026-03-03,09:00,17:00\n"), /row 2/);
  assert.throws(() => importShifts(header + good + "s5,2026-03-03,09:00,09:00,nurse\n"), RangeError);
  assert.throws(() => importShifts("id,date,start,end\n" + "s6,2026-03-02,09:00,17:00\n"), RangeError);
  assert.deepEqual(listShifts().map((shift) => shift.id), ["s0"]);
});
`,
  "acceptance/cli.test.js": String.raw`import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "roster.js");
const folder = mkdtempSync(join(tmpdir(), "roster-"));
const write = (name, text) => {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
};
const people = write(
  "people.json",
  JSON.stringify([
    { id: "bo", name: "Bo", roles: ["Nurse", "Doctor"] },
    { id: "ana", name: "Ana", roles: ["nurse"] },
  ]),
);
const header = "id,date,start,end,role\n";
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
const refused = (result) => {
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^roster:/);
  assert.equal(result.stdout, "");
};

test("prints the plan of a week", () => {
  const shifts = write(
    "week.csv",
    header +
      "s2,2026-03-03,09:00,17:00,nurse\n" +
      "s1,2026-03-02,09:00,17:00,nurse\n" +
      "s3,2026-03-04,09:00,13:00,doctor\n" +
      "s4,2026-03-05,09:00,17:00,surgeon\n" +
      "s5,2026-03-06,09:00,17:00,surgeon\n" +
      "s6,2026-03-09,09:00,17:00,surgeon\n",
  );
  const result = run("plan", people, shifts, "2026-W10");
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    "Week 2026-W10",
    "bo Bo: 12h 00m (2)",
    "ana Ana: 8h 00m (1)",
    "Unfilled: s4, s5",
  ]);
});
test("says when every shift is filled", () => {
  const shifts = write("full.csv", header + "s1,2026-03-02,22:00,06:00,nurse\n");
  const result = run("plan", people, shifts, "2026-W10");
  assert.equal(result.status, 0);
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    "Week 2026-W10",
    "ana Ana: 8h 00m (1)",
    "bo Bo: 0h 00m (0)",
    "Unfilled: none",
  ]);
});
test("refuses a missing argument or another command", () => {
  const shifts = write("ok.csv", header + "s1,2026-03-02,09:00,17:00,nurse\n");
  refused(run("plan", people, shifts));
  refused(run());
  refused(run("print", people, shifts, "2026-W10"));
});
test("refuses a file it cannot read or a week it cannot use", () => {
  const shifts = write("ok2.csv", header + "s1,2026-03-02,09:00,17:00,nurse\n");
  refused(run("plan", join(folder, "missing.json"), shifts, "2026-W10"));
  refused(run("plan", people, join(folder, "missing.csv"), "2026-W10"));
  refused(run("plan", people, shifts, "2026-10"));
});
test("refuses people or shifts the store refuses", () => {
  const shifts = write("bad.csv", header + "s1,2026-03-02,09:00,17:00,nurse\ns1,2026-03-03,09:00,17:00,nurse\n");
  refused(run("plan", people, shifts, "2026-W10"));
  const twice = write("twice.json", JSON.stringify([{ id: "ana", name: "Ana" }, { id: "ana", name: "Ana" }]));
  refused(run("plan", twice, write("ok3.csv", header), "2026-W10"));
  refused(run("plan", write("object.json", "{}"), write("ok4.csv", header), "2026-W10"));
});
`,
};

export const ROSTER_TASK = {
  id: "roster-plan",
  files: FILES,
  spec: SPEC,
  hidden: HIDDEN,
  hiddenTests: 60,
  check: "npm test",
};
