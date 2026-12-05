import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProjectNewChatButton } from "./chat-history-project-action.js";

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
    const wrapper = ProjectNewChatButton({ projectName: "alpha", disabled: false, onNewChat });
    const button = wrapper.props.children as ReactElement<{ onClick(): void }>;
    expect(isValidElement(button)).toBe(true);
    button.props.onClick();
    expect(onNewChat).toHaveBeenCalledTimes(1);
  });
});
