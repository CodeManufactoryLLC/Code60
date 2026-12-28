import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { isHtmlPath, type OpenWithChoice } from "../bridge/index.js";
import { AnchoredMenu } from "./anchored-menu.js";
import { Button as AppButton } from "./carbon/button.js";
import type { TreePoint, TreeSelection } from "./carbon/tree.js";
import { errorMessage } from "./error-message.js";
import { Modal } from "./modal.js";
import {
  type AppsState,
  itemName,
  menuTargets,
  openItems,
  openMenuItems,
  runConfirmation,
  type TreeOpener,
} from "./tree-open-model.js";

interface Asking {
  runnable: readonly string[];
  answer(run: boolean): void;
}

interface MenuState {
  point: TreePoint;
  paths: string[];
  apps: AppsState;
}

export interface TreeOpenMenu {
  /** The tree's selection, which several items can share once Open is offered. */
  selection: TreeSelection | undefined;
  /** Opens the row menu; undefined while the tree offers none. */
  onContextMenu: ((id: string, point: TreePoint) => void) | undefined;
  /** Opens an item in its default app, as a double-click does. */
  onOpen: ((id: string) => void) | undefined;
  /** The open menu, or the question before items run as programs, to render beside the tree. */
  menu: ReactNode;
}

/**
 * Open and Open with for a file tree's rows: a right-click menu, several selected rows, and a
 * double-click that opens a file in its default app. The apps are asked for as the menu opens,
 * so they are usually listed by the time the person points at Open with. `onPreview` shows one
 * HTML file as a page.
 */
export function useTreeOpenMenu(
  opener: TreeOpener | undefined,
  onPreview?: (path: string) => void,
): TreeOpenMenu {
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  // Asks before items run as programs; closing the dialog any way but Run is a no.
  const confirm = useCallback(
    (runnable: readonly string[]) =>
      new Promise<boolean>((resolve) =>
        setAsking({
          runnable,
          answer: (run) => {
            setAsking(null);
            resolve(run);
          },
        }),
      ),
    [],
  );
  const ticket = useRef(0);
  const latest = useRef(opener);
  latest.current = opener;
  // A tree without Open never keeps a menu open, and a request it started is ignored.
  useEffect(() => {
    if (opener) return;
    ticket.current++;
    setMenu(null);
  }, [opener]);
  const show = useCallback(
    (id: string, point: TreePoint) => {
      const current = latest.current;
      if (!current) return;
      const paths = menuTargets(id, selected);
      if (paths.length === 1) setSelected(paths);
      const request = ++ticket.current;
      setMenu({ point, paths, apps: { status: "loading" } });
      if (!current.openWith) return;
      const settle = (apps: AppsState) => {
        if (request === ticket.current) setMenu((now) => now && { ...now, apps });
      };
      current.apps(paths).then(
        (apps) => settle({ status: "ready", apps }),
        (cause) => settle({ status: "failed", message: errorMessage(cause) }),
      );
    },
    [selected],
  );
  const close = useCallback(() => {
    ticket.current++;
    setMenu(null);
  }, []);
  const choose = (paths: readonly string[]) => (choice: OpenWithChoice) => {
    close();
    const current = latest.current;
    if (current) void openItems(current, paths, choice, confirm);
  };
  const [only, ...others] = menu?.paths ?? [];
  const preview =
    opener?.preview && onPreview && only !== undefined && !others.length && isHtmlPath(only)
      ? () => {
          close();
          onPreview(only);
        }
      : undefined;
  return {
    selection: opener ? { ids: selected, onChange: setSelected } : undefined,
    onContextMenu: opener ? show : undefined,
    onOpen: opener
      ? (id) => {
          void openItems(opener, [id], { kind: "default" }, confirm);
        }
      : undefined,
    menu: (
      <>
        {menu && opener && (
          <AnchoredMenu
            className="tree-open-menu"
            label={menu.paths.length > 1 ? `${menu.paths.length} selected items` : "File actions"}
            x={menu.point.x}
            y={menu.point.y}
            items={openMenuItems(opener, menu.apps, choose(menu.paths), preview)}
            onClose={close}
          />
        )}
        {asking && <RunConfirmation asking={asking} />}
      </>
    ),
  };
}

/** Cancel is the default: with a danger action in the footer, the dialog focuses Cancel first. */
function RunConfirmation({ asking }: { asking: Asking }) {
  const { title, text } = runConfirmation(asking.runnable);
  return (
    <Modal
      size="sm"
      title={title}
      busy={false}
      className="tree-open-run"
      onClose={() => asking.answer(false)}
      footer={
        <>
          <AppButton type="button" variant="secondary" onClick={() => asking.answer(false)}>
            Cancel
          </AppButton>
          <AppButton type="button" className="destructive" onClick={() => asking.answer(true)}>
            Run
          </AppButton>
        </>
      }
    >
      <p>{text}</p>
      {asking.runnable.length > 1 && (
        <ul className="tree-open-run-list">
          {asking.runnable.map((path) => (
            <li key={path} title={path}>
              {itemName(path)}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
