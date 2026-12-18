import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { removeWallpaper, saveWallpaper } from "./factory-wallpaper.js";
import { FactoryWallpaperSetting } from "./factory-wallpaper-setting.js";

// The control runs outside React: its two pieces of state live here between renders.
const state = vi.hoisted(() => ({
  wallpaper: undefined as string | undefined,
  slots: [] as unknown[],
  index: 0,
  click: (() => undefined) as () => void,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useId: () => "wallpaper",
  useRef: () => ({ current: { click: () => state.click() } }),
  useState: (initial: unknown) => {
    const index = state.index++;
    if (!(index in state.slots)) state.slots[index] = initial;
    return [
      state.slots[index],
      (next: unknown) => {
        state.slots[index] = next;
      },
    ];
  },
}));
vi.mock("./factory-wallpaper.js", async (original) => ({
  ...(await original<typeof import("./factory-wallpaper.js")>()),
  useFactoryWallpaper: () => state.wallpaper,
  saveWallpaper: vi.fn(async () => undefined),
  removeWallpaper: vi.fn(async () => undefined),
}));

afterEach(() => {
  state.wallpaper = undefined;
  state.slots = [];
  state.click = () => undefined;
  vi.clearAllMocks();
});

type Props = {
  children?: ReactNode;
  onClick?(): void;
  onChange?(event: { target: { files: File[] | null; value: string } }): void;
  disabled?: boolean;
  src?: string;
  role?: string;
};

function render() {
  state.index = 0;
  return FactoryWallpaperSetting() as ReactElement<Props>;
}

function elements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Props>(node)) return [];
  return [node, ...elements(node.props.children)];
}

function text(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(text).join("");
  return isValidElement<Props>(node) ? text(node.props.children) : "";
}

const button = (tree: ReactElement<Props>, label: string) => {
  const found = elements(tree).find((element) => text(element.props.children) === label);
  if (!found) throw new Error(`No ${label} button.`);
  return found;
};
const input = (tree: ReactElement<Props>) => {
  const found = elements(tree).find((element) => element.type === "input");
  if (!found?.props.onChange) throw new Error("No file input.");
  return found.props.onChange;
};
const pick = (tree: ReactElement<Props>, files: File[] | null) => {
  const target = { files, value: "C:\\fakepath\\chosen" };
  input(tree)({ target });
  // The input forgets the choice, so choosing the same file again still counts.
  expect(target.value).toBe("");
};
const problem = () => state.slots[0];
const busy = () => state.slots[1];

it("Choose Image opens the file picker", () => {
  const click = vi.fn();
  state.click = click;
  button(render(), "Choose Image").props.onClick?.();
  expect(click).toHaveBeenCalledOnce();
});

it("refuses a file that is not an image and keeps nothing", () => {
  pick(render(), [new File(["%PDF"], "notes.pdf", { type: "application/pdf" })]);
  expect(problem()).toBe("Choose an image file.");
  expect(saveWallpaper).not.toHaveBeenCalled();
  const alert = elements(render()).find((element) => element.props.role === "alert");
  expect(text(alert?.props.children)).toBe("Choose an image file.");
});

it("does nothing when the picker closes without a file", () => {
  pick(render(), null);
  expect(saveWallpaper).not.toHaveBeenCalled();
  expect(problem()).toBeUndefined();
});

it("keeps a chosen image, busy until it is saved", async () => {
  const image = new File(["picture"], "skyline.png", { type: "image/png" });
  pick(render(), [image]);
  expect(saveWallpaper).toHaveBeenCalledExactlyOnceWith(image);
  expect(busy()).toBe(true);
  expect(button(render(), "Choose Image").props.disabled).toBe(true);
  await vi.waitFor(() => expect(busy()).toBe(false));
  expect(problem()).toBeUndefined();
});

it("says why an image could not be kept", async () => {
  vi.mocked(saveWallpaper).mockRejectedValueOnce(new Error("The disk is full."));
  pick(render(), [new File(["picture"], "skyline.png", { type: "image/png" })]);
  await vi.waitFor(() => expect(problem()).toBe("The disk is full."));
  expect(busy()).toBe(false);
});

it("shows the saved wallpaper, offers to replace it, and removes it", async () => {
  state.wallpaper = "blob:http://127.0.0.1/wallpaper";
  const tree = render();
  const preview = elements(tree).find((element) => element.type === "img");
  expect(preview?.props.src).toBe("blob:http://127.0.0.1/wallpaper");
  button(tree, "Replace Image");
  const remove = button(tree, "Remove");
  expect(remove.props.disabled).toBe(false);
  remove.props.onClick?.();
  expect(removeWallpaper).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(busy()).toBe(false));
});
