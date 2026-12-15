import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NewAssistantButton, ProjectNewChatButton } from "./chat-history-project-action.js";

describe("project New chat action", () => {
  it("names the project it starts a chat in", () => {
    const markup = renderToStaticMarkup(
      <ProjectNewChatButton projectName="alpha" disabled={false} onNewChat={() => {}} />,
    );
    expect(markup).toContain('class="chat-history-project-new-chat"');
    // Carbon labels the button by its tooltip, so the tooltip text is the accessible name.
    const labelledBy = /<button[^>]*aria-labelledby="([^"]+)"/.exec(markup)?.[1];
    expect(labelledBy).toBeTruthy();
    expect(markup).toMatch(new RegExp(`id="${labelledBy}"[^>]*>(<[^>]+>)*New chat in alpha<`));
    expect(markup).not.toMatch(/<button[^>]*disabled/);
  });

  it("is disabled while the project cannot start a chat", () => {
    const markup = renderToStaticMarkup(
      <ProjectNewChatButton projectName="alpha" disabled onNewChat={() => {}} />,
    );
    expect(markup).toMatch(/<button[^>]*disabled/);
  });

  it("starts a chat when pressed", () => {
    const onNewChat = vi.fn();
    const button = ProjectNewChatButton({ projectName: "alpha", disabled: false, onNewChat });
    expect(isValidElement(button)).toBe(true);
    (button as ReactElement<{ onClick(): void }>).props.onClick();
    expect(onNewChat).toHaveBeenCalledTimes(1);
  });
});

describe("New Assistant action", () => {
  it("is named New Assistant and carries the id Chats focuses", () => {
    const markup = renderToStaticMarkup(
      <NewAssistantButton id="chat-history-new-assistant" disabled={false} onCreate={() => {}} />,
    );
    expect(markup).toContain('id="chat-history-new-assistant"');
    expect(markup).toMatch(/>(<[^>]+>)*New Assistant</);
  });
});
