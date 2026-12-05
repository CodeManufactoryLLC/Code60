import { Button, Layer, Search } from "@carbon/react";
import { useId, useState } from "react";
import { formatKeys, type KeyScope } from "../bridge/index.js";
import { commandGroups, scopeLabel, widgetKeys } from "./command-registry.js";
import { type Keymap, usableBindings } from "./keymap.js";
import { Modal } from "./modal.js";

interface ReferenceRow {
  command: string;
  title: string;
  /** Each usable binding as people read it. */
  keys: string[];
  scope: KeyScope;
}
export interface ReferenceGroup {
  name: string;
  rows: ReferenceRow[];
}

/** Lowercase key names in a binding, such as `mod`, `shift`, `g` and `c` for `Mod+Shift+G C`. */
const keyTokens = (keys: string) => keys.toLowerCase().split(/[ +]/);

/**
 * The bound commands grouped as the palette groups them. A query keeps rows whose title has every
 * word, or whose keys name every word (typing "g" lists every G sequence); key matches come first.
 */
export function referenceGroups(keymap: Keymap, query: string): ReferenceGroup[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const groups = new Map<string, { row: ReferenceRow; byKeys: boolean }[]>();
  for (const definition of keymap.definitions) {
    const bindings = usableBindings(keymap, definition.command);
    if (!bindings.length) continue;
    const title = definition.title.toLowerCase();
    const tokens = bindings.flatMap((binding) => keyTokens(binding.keys));
    const byKeys = words.length > 0 && words.every((word) => tokens.includes(word));
    const byTitle = words.every((word) => title.includes(word));
    if (!byKeys && !byTitle) continue;
    const entries = groups.get(definition.group) ?? [];
    entries.push({
      byKeys,
      row: {
        command: definition.command,
        title: definition.title,
        keys: bindings.map((binding) => formatKeys(binding.sequence, keymap.platform)),
        scope: definition.scope,
      },
    });
    groups.set(definition.group, entries);
  }
  return [...groups.entries()]
    .sort(
      ([a, aEntries], [b, bEntries]) =>
        Number(bEntries.some((entry) => entry.byKeys)) -
          Number(aEntries.some((entry) => entry.byKeys)) ||
        commandGroups.indexOf(a as (typeof commandGroups)[number]) -
          commandGroups.indexOf(b as (typeof commandGroups)[number]),
    )
    .map(([name, entries]) => ({
      name,
      rows: [...entries]
        .sort((a, b) => Number(b.byKeys) - Number(a.byKeys))
        .map((entry) => entry.row),
    }));
}

/** Mod+/ or `?`: every active shortcut, searchable by name or by key (plan section 4.2). */
export function ShortcutReference({
  keymap,
  onClose,
  onCustomize,
}: {
  keymap: Keymap;
  onClose(): void;
  onCustomize(): void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const groups = referenceGroups(keymap, query);
  const words = query.toLowerCase().trim();
  const widgets = widgetKeys.filter(
    (entry) => !words || `${entry.keys} ${entry.action}`.toLowerCase().includes(words),
  );
  return (
    <Modal
      title="Keyboard shortcuts"
      busy={false}
      passive
      wide
      initialFocus="input"
      className="shortcut-reference"
      onClose={onClose}
    >
      <div className="shortcut-reference-search">
        <Layer>
          <Search
            id={`${id}-search`}
            size="lg"
            labelText="Search shortcuts"
            placeholder="Search by name or key"
            closeButtonLabelText="Clear search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onClear={() => setQuery("")}
          />
        </Layer>
        <Button
          kind="ghost"
          size="md"
          onClick={() => {
            onClose();
            onCustomize();
          }}
        >
          Customize
        </Button>
      </div>
      <div className="shortcut-reference-list" aria-live="polite">
        {groups.length === 0 && widgets.length === 0 && (
          <p className="shortcut-reference-empty">No shortcuts match.</p>
        )}
        {groups.map((group) => (
          <table key={group.name} className="shortcut-reference-table">
            <caption>{group.name}</caption>
            <tbody>
              {group.rows.map((row) => (
                <tr key={row.command}>
                  <th scope="row">
                    {row.title}
                    {row.scope !== "global" && (
                      <span className="shortcut-reference-scope">{scopeLabel(row.scope)}</span>
                    )}
                  </th>
                  <td>
                    {row.keys.map((keys, index) => (
                      <span key={keys}>
                        {index > 0 && <span className="shortcut-reference-or"> or </span>}
                        <kbd>{keys}</kbd>
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
        {widgets.length > 0 && (
          <table className="shortcut-reference-table">
            <caption>In lists, menus and fields</caption>
            <tbody>
              {widgets.map((entry) => (
                <tr key={entry.keys}>
                  <th scope="row">{entry.action}</th>
                  <td>
                    <kbd>{entry.keys}</kbd>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}
