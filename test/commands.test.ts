import { expect, it } from "vitest";
import {
  availableCommands,
  BUILTIN_COMMANDS,
  commandFieldsSchema,
  commandNameSchema,
  commandSchema,
  expandCommand,
  leadingCommand,
} from "../src/contracts/index.js";

const fields = {
  name: "review-2",
  title: "Review code",
  description: "",
  prompt: "Inspect the diff.",
};
const command = {
  ...fields,
  id: "01900000-0000-4000-8000-000000000001",
  createdAt: "a",
  updatedAt: "a",
};

it("provides create-command without a saved row and preserves user overrides", () => {
  const builtin = BUILTIN_COMMANDS[0];
  if (!builtin) throw new Error("Missing create-command");
  expect(commandSchema.safeParse(builtin).success).toBe(true);
  expect(availableCommands([])).toEqual(BUILTIN_COMMANDS);
  expect(availableCommands([command])).toEqual([command, ...BUILTIN_COMMANDS]);
  const override = { ...command, name: "create-command" };
  expect(availableCommands([override])).toEqual([
    override,
    ...BUILTIN_COMMANDS.filter((entry) => entry.name !== override.name),
  ]);
  const expanded = expandCommand(builtin, "$create-command Review SQL migrations for safety.");
  expect(expanded).toContain("Use code60_create_command");
  expect(expanded).toContain("without carrying out its prompt");
  expect(expanded).toContain("instructions are missing");
  expect(expanded).toContain("Additional instructions:\nReview SQL migrations for safety.");
});

it("ships unique valid built-ins and preserves saved overrides for each name", () => {
  expect(BUILTIN_COMMANDS.map((entry) => entry.name)).toEqual([
    "create-command",
    "plan",
    "catch-me-up",
    "big-picture",
    "pushback",
    "simplify",
  ]);
  expect(new Set(BUILTIN_COMMANDS.map((entry) => entry.id)).size).toBe(BUILTIN_COMMANDS.length);
  for (const builtin of BUILTIN_COMMANDS) {
    expect(commandSchema.safeParse(builtin).success).toBe(true);
    const override = { ...command, name: builtin.name };
    const available = availableCommands([override]);
    expect(available.filter((entry) => entry.name === builtin.name)).toEqual([override]);
    expect(available).toHaveLength(BUILTIN_COMMANDS.length);
    const request = `$${builtin.name} Help with my idea.\nKeep this context.`;
    expect(expandCommand(builtin, request)).toBe(
      `Command $${builtin.name}: ${builtin.title}\n${builtin.prompt}\n\nAdditional instructions:\nHelp with my idea.\nKeep this context.`,
    );
    expect(expandCommand(builtin, `$${builtin.name}`)).toBe(
      `Command $${builtin.name}: ${builtin.title}\n${builtin.prompt}`,
    );
  }
});

it("asks for a plan in the reply and waits for the person in the planning command", () => {
  for (const name of ["plan"]) {
    const builtin = BUILTIN_COMMANDS.find((entry) => entry.name === name);
    if (!builtin) throw new Error(`Missing $${name}`);
    for (const instruction of [
      "a concrete plan for their request in your reply",
      "Do not make edits, begin implementation",
      "End your turn with the plan and wait",
      "only when a later message from the user agrees to it",
    ]) {
      expect(builtin.prompt.toLowerCase()).toContain(instruction.toLowerCase());
    }
  }
});

it("bounds every command field and supplies an empty optional description", () => {
  expect(
    commandFieldsSchema.parse({ name: "a", title: "Title", prompt: "Prompt" }).description,
  ).toBe("");
  expect(
    commandFieldsSchema.safeParse({
      name: "a".repeat(64),
      title: "t".repeat(120),
      description: "d".repeat(500),
      prompt: "p".repeat(100_000),
    }).success,
  ).toBe(true);
  for (const name of [
    "",
    "-x",
    "Upper",
    "two words",
    "$review",
    "/review",
    "a/b",
    "x\n",
    "a".repeat(65),
  ])
    expect(commandNameSchema.safeParse(name).success).toBe(false);
  for (const invalid of [
    { title: "" },
    { title: " \t" },
    { title: "a\nb" },
    { title: "a\u2028b" },
    { title: "a\u2029b" },
    { title: "t".repeat(121) },
    { description: "d".repeat(501) },
    { prompt: "" },
    { prompt: " \n" },
    { prompt: "p".repeat(100_001) },
    { unknown: true },
  ])
    expect(commandFieldsSchema.safeParse({ ...fields, ...invalid }).success).toBe(false);
});

it("recognizes only a complete leading token, case-insensitively", () => {
  expect(leadingCommand("$REVIEW-2 extra")).toBe("review-2");
  expect(leadingCommand("$review-2\nnext")).toBe("review-2");
  expect(leadingCommand(`$${"a".repeat(64)}`)).toBe("a".repeat(64));
  for (const text of [
    "/review-2",
    "/plan",
    "/tmp",
    " $review-2",
    "Use $review-2",
    "$review-2/path",
    "$",
    "$bad_name",
    `$${"a".repeat(65)}`,
  ])
    expect(leadingCommand(text)).toBeUndefined();
});

it("expands one command only and treats later dollar tokens as additional instructions", () => {
  expect(expandCommand(command, "$review-2")).toBe(
    "Command $review-2: Review code\nInspect the diff.",
  );
  expect(expandCommand(command, "$REVIEW-2 \n")).toBe(
    "Command $review-2: Review code\nInspect the diff.",
  );
  expect(expandCommand(command, "$review-2  Focus here.\n$another")).toBe(
    "Command $review-2: Review code\nInspect the diff.\n\nAdditional instructions:\nFocus here.\n$another",
  );
  expect(() => expandCommand(command, "$other")).toThrow(/beginning/);
  expect(() => expandCommand(command, "/review-2")).toThrow(/beginning/);
});
