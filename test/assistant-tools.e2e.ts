import { expect, type Locator, test } from "@playwright/test";
import { createDatabase, onboard, openChat } from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";

test("browser: Relay creates, renames, pauses, resumes and deletes an assistant through cards", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--relay", "--session-info"], false);
  try {
    const { page } = await fixture.open();
    const shot = async (name: string, target: Locator) => {
      const path = info.outputPath(`${name}.png`);
      await target.screenshot({ path });
      await info.attach(name, { path, contentType: "image/png" });
    };
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openChat(page);
    const chat = () => page.locator(".orchestration-chat-page:visible");
    /** The person asks Relay for a change; the fake agent passes it to code60_change_assistant. */
    const ask = async (change: Record<string, unknown>) => {
      const composer = chat().getByRole("textbox", { name: "Message", exact: true });
      await composer.fill(`Assistant: ${JSON.stringify(change)}`);
      await composer.press("Enter");
    };
    const card = (title: string) => chat().getByRole("form", { name: title, exact: true });
    const press = (form: Locator, name: string) =>
      form.locator(".option-card-footer").getByRole("button", { name, exact: true }).click();
    const rows = page.locator('[data-conversation-id^="custom-agent:"]');

    await ask({
      action: "create",
      name: "Docs Keeper",
      instructions: "Keep the docs in step with the code.",
    });
    const create = card("Create assistant Docs Keeper");
    await expect(create).toBeVisible();
    await expect(chat()).toContainText("Waiting for your answer on the card.");
    await expect(create).toContainText("Keep the docs in step with the code.");
    await expect(create).toContainText("No schedule: works only when messaged");
    // Nothing exists before the person confirms.
    await expect(rows).toHaveCount(0);
    await shot("1-create", create);
    await press(create, "Create");
    await expect(create).toHaveCount(0);
    await expect(chat()).toContainText("Heard: Confirmed: Create assistant Docs Keeper");
    await expect(rows.filter({ hasText: "Docs Keeper" })).toHaveCount(1);

    await ask({ action: "edit", find: "Docs Keeper", name: "Docs Writer" });
    const edit = card("Change assistant Docs Keeper");
    await expect(edit.locator("del")).toHaveText("Docs Keeper");
    await expect(edit.locator("ins")).toHaveText("Docs Writer");
    await shot("2-edit", edit);
    await press(edit, "Save changes");
    await expect(chat()).toContainText("Heard: Confirmed: Change assistant Docs Keeper");
    await expect(rows.filter({ hasText: "Docs Writer" })).toHaveCount(1);

    await ask({ action: "pause", find: "Docs Writer" });
    const pause = card("Pause assistant Docs Writer");
    await expect(pause).toContainText("takes no messages and its schedules stop");
    await shot("3-pause", pause);
    await press(pause, "Pause");
    await expect(chat()).toContainText("Heard: Confirmed: Pause assistant Docs Writer");

    await ask({ action: "resume", find: "Docs Writer" });
    const resume = card("Resume assistant Docs Writer");
    await expect(resume).toContainText("takes messages again");
    await shot("4-resume", resume);
    await press(resume, "Resume");
    await expect(chat()).toContainText("Heard: Confirmed: Resume assistant Docs Writer");

    // Warnings do not block the change; Cancel declines it and nothing is made.
    await ask({
      action: "create",
      name: "Queue Watcher",
      instructions: "Watch the queue.",
      schedule: { everyMinutes: 15 },
    });
    const warned = card("Create assistant Queue Watcher");
    await expect(warned.locator(".cds--inline-notification")).toContainText(
      "more often than every 30 minutes",
    );
    await shot("5-warnings", warned);
    await press(warned, "Cancel");
    await expect(chat()).toContainText("Heard: Declined: Create assistant Queue Watcher");
    await expect(rows.filter({ hasText: "Queue Watcher" })).toHaveCount(0);

    await ask({ action: "delete", find: "Docs Writer" });
    const remove = card("Delete assistant Docs Writer");
    await expect(remove).toHaveAttribute("data-danger", "true");
    await expect(remove).toContainText("deleted for good");
    // Cancel is the danger card's default button; Delete is a danger button.
    await expect(remove.getByRole("button", { name: "Cancel", exact: true })).toHaveAttribute(
      "type",
      "submit",
    );
    await expect(remove.locator(".cds--btn--danger")).toHaveText("Delete");
    await shot("6-delete", remove);
    await press(remove, "Delete");
    await expect(chat()).toContainText("Heard: Confirmed: Delete assistant Docs Writer");
    await expect(rows).toHaveCount(0);
  } finally {
    await fixture.close();
  }
});
