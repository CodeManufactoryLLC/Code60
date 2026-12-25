import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { build } from "vite";
import { fixturePage } from "./fixtures/static-page.js";

type Entry = { content: string; priority: "high" | "medium" | "low"; status: string };
const entries = (...statuses: string[]): Entry[] =>
  [
    "Map ACP plan updates to a typed event",
    "Show the plan beside the live status",
    "Write tests for mapping and display",
  ].map((content, index) => ({
    content,
    priority: index === 0 ? "high" : "medium",
    status: statuses[index] ?? "pending",
  }));
const send = (page: Page, list: Entry[]) =>
  page.evaluate((list) => window.agentPlan.plan(list as never), list);
const top = (page: Page, kind: string) =>
  page
    .locator(`.chat-row[data-kind="${kind}"]`)
    .first()
    .evaluate((row) => {
      const box = row.getBoundingClientRect();
      return { top: box.top, height: box.height };
    });

// Supporting renderer integration: the real transcript and styles, no backend.
test("browser: the agent's plan updates live beside the status without moving the conversation", async ({
  browser,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "code60-agent-plan-"));
  let app: Awaited<ReturnType<typeof fixturePage>> | undefined;
  try {
    await build({
      configFile: false,
      define: { "process.env.NODE_ENV": JSON.stringify("development") },
      logLevel: "error",
      build: {
        outDir: directory,
        lib: {
          entry: resolve("test/fixtures/agent-plan.tsx"),
          formats: ["es"],
          fileName: () => "fixture.js",
          cssFileName: "fixture",
        },
      },
    });
    await writeFile(
      join(directory, "index.html"),
      '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="./fixture.css"><div id="root"></div><script type="module" src="./fixture.js"></script>',
    );
    app = await fixturePage(browser, directory);
    const page = app.page;
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const transcript = page.getByRole("log", { name: "Plan chat" });
    await expect(transcript.locator('.chat-row[data-kind="status"]')).toBeVisible();

    await send(page, entries("in_progress"));
    const plan = page.getByRole("region", { name: "Agent plan" });
    await expect(plan.getByRole("button", { name: "Plan, 0 of 3 done" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const list = plan.getByRole("list", { name: "Plan, 0 of 3 done" });
    await expect(list.getByRole("listitem")).toHaveText([
      /^In progress: Map ACP plan updates to a typed event\s*high priority$/,
      "To do: Show the plan beside the live status",
      "To do: Write tests for mapping and display",
    ]);
    // The plan sits directly above the live status, which stays the last row.
    await expect(transcript.locator(".chat-row").last()).toHaveAttribute("data-kind", "status");
    await expect(transcript.locator(".chat-row").nth(-2)).toHaveAttribute("data-kind", "plan");

    // A status change replaces entries in place: no row above moves or is rewritten.
    const before = {
      prompt: await top(page, "prompt"),
      reply: await top(page, "reply"),
      plan: await top(page, "plan"),
    };
    await page.evaluate(() => {
      const history = document.querySelectorAll(
        '.chat-row[data-kind="prompt"], .chat-row[data-kind="reply"], .chat-row[data-kind="steps"]',
      );
      const record = { count: 0 };
      (window as unknown as { mutations: typeof record }).mutations = record;
      const observer = new MutationObserver((changes) => {
        record.count += changes.length;
      });
      for (const row of history)
        observer.observe(row, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
    });
    await send(page, entries("completed", "in_progress"));
    await expect(plan.getByRole("button", { name: "Plan, 1 of 3 done" })).toBeVisible();
    await expect(page.locator(".chat-plan-entry").first()).toHaveAttribute(
      "data-status",
      "completed",
    );
    await expect(page.locator(".chat-plan-entry").nth(1)).toHaveAttribute(
      "data-status",
      "in_progress",
    );
    expect(await top(page, "prompt")).toEqual(before.prompt);
    expect(await top(page, "reply")).toEqual(before.reply);
    expect(await top(page, "plan")).toEqual(before.plan);
    expect(
      await page.evaluate(
        () => (window as unknown as { mutations: { count: number } }).mutations.count,
      ),
    ).toBe(0);

    const screenshots = process.env.CODE60_PLAN_SCREENSHOTS;
    if (screenshots) {
      await page.screenshot({ path: join(screenshots, "agent-plan-light.png") });
      await page.evaluate(() => window.agentPlan.scheme("dark"));
      await expect(page.locator('.carbon-app[data-color-scheme="dark"]')).toBeAttached();
      await page.screenshot({ path: join(screenshots, "agent-plan-dark.png") });
      await page.evaluate(() => window.agentPlan.scheme("light"));
    }

    // Once the turn ends the plan stays as its summary, and the reader can open it again.
    await page.evaluate(() => window.agentPlan.end());
    await expect(transcript.locator('.chat-row[data-kind="status"]')).toHaveCount(0);
    const summary = plan.getByRole("button", { name: "Plan, 1 of 3 done" });
    await expect(summary).toHaveAttribute("aria-expanded", "false");
    await expect(plan.getByRole("list")).toHaveCount(0);
    await summary.click();
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    await expect(plan.getByRole("listitem")).toHaveCount(3);

    // An empty plan clears it.
    await send(page, []);
    await expect(plan).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
