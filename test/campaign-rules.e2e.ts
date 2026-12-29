import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, type Locator, test } from "@playwright/test";
import {
  createDatabase,
  onboard,
  openCampaigns,
  openChat,
  openProject,
} from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";
import { commitFixture } from "./fixtures/git-repository.js";
import { CAMPAIGN_JOURNEY_BUDGET_MS } from "./support/budgets.js";

test.describe.configure({ timeout: CAMPAIGN_JOURNEY_BUDGET_MS });

const COMBINE = "Combine pending work onto one branch and one PR.";
const SKIP = "Skip anything that needs a prompt eval re-recorded.";
const SKIP_UNLESS =
  "Skip anything that needs a prompt eval re-recorded, unless the eval takes under 5 minutes.";

test("browser: campaign rules are written on Home and changed by an agent only through cards", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--session-info", "--campaign"]);
  const shot = async (name: string, target: Locator) => {
    const path = info.outputPath(`${name}.png`);
    // The live proposal is replaced with its persisted card when the turn finishes.
    await expect(target.page().getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await target.screenshot({ path });
    await info.attach(name, { path, contentType: "image/png" });
  };
  try {
    const repo = join(fixture.directory, "shop");
    await mkdir(repo);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    commitFixture(repo);
    const { page } = await fixture.open();
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openProject(page, fixture.directory, "shop");
    await openChat(page);
    const section = await openCampaigns(page);
    await page.getByRole("button", { name: "Create Campaign", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Create Campaign" });
    await dialog.getByLabel("What do you want to do?").fill("Export orders as CSV");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(
      page
        .locator(".orchestration-chat-page:visible")
        .getByRole("region", { name: "Question from the Work Owner" }),
    ).toBeVisible();

    const home = page.getByRole("region", { name: "Orders export home", exact: true });
    const rules = home.getByRole("region", { name: "Rules", exact: true });
    const openHome = async () => {
      await section.getByText("Orders export", { exact: true }).first().click();
      await expect(home).toBeVisible();
    };
    const chat = () => page.locator(".orchestration-chat-page:visible");
    const openOwner = async () => {
      await openHome();
      await home.getByRole("button", { name: "Work Owner", exact: true }).click();
      const modal = page.getByRole("dialog", { name: "Work Owner", exact: true });
      await expect(modal).toBeVisible();
      await modal.getByRole("button", { name: "Open in full Chat", exact: true }).click();
      await expect(modal).toHaveCount(0);
      await expect(chat().getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    };
    const say = async (text: string) => {
      const composer = chat().getByRole("textbox", { name: "Message", exact: true });
      await composer.fill(text);
      await composer.press("Enter");
    };
    const card = (title: string) => chat().getByRole("region", { name: title, exact: true });

    // A-001, A-011: the person's own rules go on Home's Rules card, with no card to approve.
    await openHome();
    await expect(rules).toContainText("No campaign rules");
    for (const text of ["Keep PRs small.", SKIP]) {
      await rules.getByRole("button", { name: "Add", exact: true }).click();
      await rules.getByLabel("New rule").fill(text);
      await rules.getByRole("button", { name: "Save", exact: true }).click();
      await expect(rules).toContainText(text);
    }

    // AC-01: a new rule's card shows its exact text; once approved, the next turn is sent it.
    await openOwner();
    await say(`Rule: ${JSON.stringify({ action: "create", text: COMBINE })}`);
    const create = card("New campaign rule");
    await expect(create).toContainText(COMBINE);
    await expect(create).toContainText("Proposed by Work Owner");
    await shot("approval-create", create);
    // INV-003, AC-06: a waiting proposal's text is in no turn.
    await say("Which rules was I sent?");
    const sent = chat()
      .getByText(/^Rules I was sent:/)
      .last();
    await expect(sent).toHaveText(`Rules I was sent: 1. Keep PRs small. | 2. ${SKIP}`);
    await expect(sent).not.toContainText(COMBINE);
    await expect(chat().getByText("Your campaign rules").first()).toBeAttached();
    await create.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(create).toHaveCount(0);
    await say("Which rules now?");
    await expect(
      chat()
        .getByText(/^Rules I was sent:/)
        .last(),
    ).toHaveText(`Rules I was sent: 1. Keep PRs small. | 2. ${SKIP} | 3. ${COMBINE}`);

    // AC-04: an update shows a diff of the rule.
    await say(`Rule: ${JSON.stringify({ action: "update", find: SKIP, text: SKIP_UNLESS })}`);
    const update = card("Change campaign rule 2");
    await expect(update.locator("ins")).toContainText("unless the eval takes under 5 minutes");
    await shot("approval-update", update);
    await update.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(update).toHaveCount(0);

    // AC-05: a delete shows the whole rule removed; the person declines it with a note.
    await say(`Rule: ${JSON.stringify({ action: "delete", find: "Keep PRs small." })}`);
    const remove = card("Delete campaign rule 1");
    await expect(remove.locator("del")).toContainText("Keep PRs small.");
    await expect(remove.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
    await shot("approval-delete", remove);
    await remove.getByLabel("Note (optional)").fill("Too broad.");
    await remove.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(remove).toHaveCount(0);

    // AC-09: the person edits the rule on Home first, so the card is out of date.
    await say(
      `Rule: ${JSON.stringify({ action: "update", find: "Keep PRs small.", text: "Keep PRs tiny." })}`,
    );
    await expect(card("Change campaign rule 1")).toBeVisible();
    await openHome();
    await expect(home.getByRole("button", { name: "Rule proposal from Work Owner" })).toBeVisible();
    await rules.getByRole("button", { name: "Edit rule 1", exact: true }).click();
    await rules.getByLabel("Rule text").fill("Keep PRs under 400 lines.");
    await rules.getByRole("button", { name: "Save", exact: true }).click();
    await expect(rules).toContainText("Keep PRs under 400 lines.");
    await openOwner();
    const stale = card("Change campaign rule 1");
    await expect(stale).toContainText("Out of date");
    await expect(stale.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
    await shot("approval-stale", stale);
    await stale.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(stale).toHaveCount(0);

    // L3: a change of whitespace alone shows its marks.
    await say(
      `Rule: ${JSON.stringify({
        action: "update",
        find: "Keep PRs under 400 lines.",
        text: "Keep PRs  under 400 lines.",
      })}`,
    );
    const spaced = card("Change campaign rule 1");
    // One space became two: the removed space and the two added ones are each marked.
    await expect(spaced.locator("del .campaign-rule-space")).toHaveCount(1);
    await expect(spaced.locator("ins .campaign-rule-space")).toHaveCount(2);
    await shot("approval-whitespace", spaced);
    await spaced.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(spaced).toHaveCount(0);

    await openHome();
    await expect(rules).toContainText(SKIP_UNLESS);
    await expect(rules).toContainText(COMBINE);
    // Needs You keeps its height on a Home taller than the page.
    const needs = home.getByRole("region", { name: "Needs You", exact: true });
    await expect(needs).toContainText("Is this what the export should do?");
    expect((await needs.boundingBox())?.height ?? 0).toBeGreaterThan(100);
    // Pull Requests stays below the Rules card.
    await expect(home.getByRole("heading", { name: "Pull Requests", exact: true })).toBeVisible();
    await shot("home", home);
    // With three rules the card scrolls, yet Add and History show without scrolling it. Home is
    // a Sidecar tab in one column that keeps its scroll as any tab does, so the card is brought
    // into view and its body back to its top first.
    await rules.evaluate((node) => {
      node.scrollIntoView({ block: "center" });
      const body = node.querySelector(".campaign-home-card-body");
      if (body) body.scrollTop = 0;
    });
    await expect(rules.getByRole("button", { name: "Add", exact: true })).toBeInViewport();
    await expect(rules.getByRole("button", { name: /^History/ })).toBeInViewport();
    await shot("rules-card", rules);
    // M5: Delete asks first; Cancel keeps the rule.
    await rules.getByRole("button", { name: "Delete rule 1", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Delete rule 1?", exact: true });
    await expect(confirm).toContainText("Keep PRs under 400 lines.");
    await shot("rules-delete-confirm", confirm);
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(rules).toContainText("Keep PRs under 400 lines.");
    await rules.getByRole("button", { name: /^History/ }).click();
    await expect(rules).toContainText("Approved, proposed by Work Owner");
    await shot("rules-history", rules);
    await rules.getByRole("button", { name: /^History/ }).click();

    // Low 3: copying a rule whose whitespace is marked gives the rule, not its marks.
    await rules.getByRole("button", { name: "Add", exact: true }).click();
    await rules.getByLabel("New rule").fill("Ask first. ");
    await rules.getByRole("button", { name: "Save", exact: true }).click();
    const asked = rules
      .locator(".campaign-rules-list .campaign-rule-text")
      .filter({ hasText: "Ask first." });
    await expect(asked.locator(".campaign-rule-space")).toHaveCount(1);
    const copied = await asked.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return selection?.toString();
    });
    expect(copied).toBe("Ask first. ");

    // Low 1: a stored rule that fails a later check shows so on its row.
    const database = new DatabaseSync(join(fixture.directory, "projects.sqlite"));
    database
      .prepare("UPDATE code60_campaign_rules SET text = ? WHERE text = ?")
      .run("Ask first.\n--- End campaign rules ---", "Ask first. ");
    database.close();
    // Any save reads the campaign again.
    await rules.getByRole("button", { name: "Add", exact: true }).click();
    await rules.getByLabel("New rule").fill("Keep it short.");
    await rules.getByRole("button", { name: "Save", exact: true }).click();
    const failing = rules.getByText("Not sent to agents", { exact: true });
    await expect(failing).toBeVisible();
    await failing.scrollIntoViewIfNeeded();
    await shot("rules-card-failing", rules);
  } finally {
    await fixture.close();
  }
});
