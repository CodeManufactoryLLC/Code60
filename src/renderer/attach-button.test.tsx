import { Children, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AttachButton, pickedFiles } from "./attach-button.js";

const ref = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useRef: () => ref,
}));

describe("chat attachment button", () => {
  it("renders a labeled, keyboard-reachable paperclip with a multi-file picker", () => {
    const html = renderToStaticMarkup(<AttachButton disabled={false} onFiles={() => {}} />);
    expect(html).toContain('aria-label="Attach files"');
    expect(html).toContain('data-tooltip="Attach text or code files"');
    expect(html).toContain('type="file"');
    expect(html).toContain("multiple");
    expect(html).not.toMatch(/<button[^>]*disabled/);
    expect(renderToStaticMarkup(<AttachButton disabled onFiles={() => {}} />)).toMatch(
      /<button[^>]*disabled/,
    );
  });
  it("opens the picker and hands on chosen files, leaving the draft alone on cancel", () => {
    const onFiles = vi.fn();
    const tree = AttachButton({ disabled: false, onFiles }) as ReactElement<{
      children: ReactElement<{ onClick?: () => void; onChange?: (event: unknown) => void }>[];
    }>;
    const [button, input] = Children.toArray(tree.props.children).filter(isValidElement) as [
      ReactElement<{ onClick: () => void }>,
      ReactElement<{ onChange: (event: unknown) => void }>,
    ];
    const click = vi.fn();
    ref.current = { click };
    button.props.onClick();
    expect(click).toHaveBeenCalledOnce();
    const file = new File(["x"], "a.md");
    const target = { files: [file], value: "C:\\fakepath\\a.md" };
    input.props.onChange({ currentTarget: target });
    expect(onFiles).toHaveBeenCalledWith([file]);
    expect(target.value).toBe("");
    pickedFiles({ currentTarget: { files: null, value: "" } as never }, onFiles);
    expect(onFiles).toHaveBeenCalledOnce();
  });
});
