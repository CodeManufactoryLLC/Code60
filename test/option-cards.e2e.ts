import { expect, test } from "@playwright/test";
import { createDatabase, onboard, openChat } from "./fixtures/browser-actions.js";
import { browserApp } from "./fixtures/browser-app.js";

test("browser: a card of questions is answered step by step and kept across a restart", async ({
  browser,
}, info) => {
  const fixture = await browserApp(browser, ["--relay", "--session-info"], false);
  try {
    let { page } = await fixture.open();
    const shot = async (name: string) => {
      const path = info.outputPath(`${name}.png`);
      await page.screenshot({ path });
      await info.attach(name, { path, contentType: "image/png" });
    };
    await onboard(page);
    await createDatabase(page, fixture.directory);
    await openChat(page);
    const chat = () => page.locator(".orchestration-chat-page:visible");
    const send = async (text: string) => {
      const composer = chat().getByRole("textbox", { name: "Message", exact: true });
      await composer.fill(text);
      await composer.press("Enter");
    };
    const card = (name: string) => page.getByRole("form", { name, exact: true });
    await send("Ask how to export");
    await expect(chat()).toContainText("I need three decisions.");
    await expect(card("Export format")).toBeVisible();

    // An open tab reconnects after the restart and could take control before the new one loads.
    await page.context().close();
    await fixture.restart();
    page = (await fixture.open()).page;
    await openChat(page);
    const form = card("Export format");
    const button = (name: string) =>
      form.locator(".option-card-footer").getByRole("button", { name, exact: true });
    await expect(form).toBeVisible();
    await expect(button("Previous")).toBeDisabled();
    const next = await button("Next").boundingBox();
    await button("Next").click();
    await expect(form.getByRole("alert")).toHaveText("Choose an answer.");
    await form.getByText("Order number", { exact: true }).click();
    await form.getByText("Other", { exact: true }).first().click();
    await form
      .getByRole("textbox", { name: "Other: Which columns should it include?" })
      .fill("Refunds");
    await shot("1-several");
    await button("Next").click();

    // The first control of the new step has focus, and the buttons have not moved.
    await expect(form.getByRole("radio").first()).toBeFocused();
    expect((await button("Next").boundingBox())?.x).toBe(next?.x);
    await form.getByText("In the background (recommended)").click();
    await shot("2-one");
    await button("Previous").click();
    await expect(
      form.getByRole("textbox", { name: "Other: Which columns should it include?" }),
    ).toHaveValue("Refunds");
    await button("Next").click();
    await expect(form.getByRole("radio", { name: /^In the background/ })).toBeChecked();
    await button("Next").click();
    await form.getByRole("textbox", { name: "What should the file be called?" }).fill("orders.csv");
    await shot("3-text");
    await page.setViewportSize({ width: 480, height: 900 });
    await shot("4-narrow");
    await page.setViewportSize({ width: 1600, height: 1000 });
    await button("Send").click();
    await expect(form).toHaveCount(0);
    await expect(chat()).toContainText("Columns: Order number, Refunds");
    await expect(chat()).toContainText("Large exports: In the background");
    await expect(chat()).toContainText("File name: orders.csv");
    await expect(chat()).toContainText("Building the export with your answers.");

    // One question needs no steps. Not now sends nothing and keeps the card; You decide leaves
    // the decision to the agent.
    await send("Ask one thing");
    const single = card("Which date format?");
    await expect(single.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await expect(single.getByRole("button", { name: "Previous", exact: true })).toHaveCount(0);
    await shot("5-single");
    const folded = page.locator(".option-card-folded");
    await single.getByRole("button", { name: "Not now", exact: true }).click();
    await expect(folded).toContainText("Not answered. Nothing was sent");
    await expect(chat()).not.toContainText("I decided it myself.");
    await shot("6-not-now");
    await folded.getByRole("button", { name: "Answer now", exact: true }).click();
    await single
      .locator(".option-card-footer")
      .getByRole("button", { name: "You decide", exact: true })
      .click();
    await expect(single).toHaveCount(0);
    await expect(chat()).toContainText("I decided it myself.");
    // The transcript says Code60 sent the answer, and shows it without the agent's frame.
    await expect(chat()).toContainText("Answered on a card. Code60 sent this for you.");
    await expect(chat()).not.toContainText("--- Answer on a card ---");
  } finally {
    await fixture.close();
  }
});
