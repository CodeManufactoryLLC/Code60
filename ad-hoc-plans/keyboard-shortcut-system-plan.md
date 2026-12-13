# Keyboard shortcut system plan

Status: phases 0 to 3 implemented; phase 4 blocked (see "Implementation notes" below). Open
decisions (section 9) use their recommended defaults until the owner decides otherwise.

## Implementation notes

Where the build differs from the plan below:

- **Phase 4 is blocked.** `src/shell/AGENTS.md` says the shell adds no IPC channels, preload
  script or second control path, and the desktop shell design keeps the window without a bridge to the
  shell (`SEC-1.6.2`). Native menu accelerators need such a bridge, so they wait for an owner
  decision to amend those rules. Section 5.5 is unchanged so the design is ready then.
- **Storage.** The keymap is saved under a `keybindings` key in `desktop.json` through
  `filePreferences`, not a separate `keybindings.json` (decision 1 holds: it is backend
  storage shared by the browser and the desktop app). A malformed entry keeps the defaults and
  leaves the file untouched.
- **Saved Commands.** A bound saved Command inserts `$name` into the open chat's message box
  rather than sending it, so a stray key never starts a turn.
- **Chat.** Chat is an internal page with no Pages entry, so `G C` runs a new "Go to chat"
  command in the Chat group.
- **Pickers.** Number keys choose options in the mode and model picker
  (`SessionOptionPicker`). Task status and priority pickers, and item letters on Sessions
  table and Worker rows, are not done yet; conversation rows have `R` and `E`.
- **Governance.** The `UX-4.3` proposal (section 5.6) is not written into
  `ui-ux-standards.md`: it needs owner approval and that document is at its size limit.
- **Capabilities.** The catalog folds Keyboard Shortcuts into the Settings capability, because
  a separate entry pushed `customization.md` past its line limit.

Prior art: section 4 borrows from Linear's shortcut design: "G then X" navigation
sequences, a command palette that starts with the focused item, single-letter actions on the
focused item, pickers that filter as you type and choose with number keys, and a searchable `?`
reference ([Navigating Linear](https://linear.app/enablement/guide/navigating-linear),
[contextual command menu](https://linear.app/changelog/2019-10-07-contextual-command-menu),
[keyboard shortcuts help](https://linear.app/changelog/2021-03-25-keyboard-shortcuts-help)).
Unlike Linear as far as its public documentation shows, Code60 also lets users remap
every shortcut.

## 1. Goal

Give Code60 one keyboard shortcut system that is complete, discoverable and customizable:

- Every app command is reachable from the keyboard, and its shortcut is shown wherever the
  command is shown (command palette, tooltips, menus, accessible names).
- Users can see every shortcut on one page, rebind or disable any app shortcut, resolve
  conflicts, reset to defaults, and carry their keymap between installations.
- Shortcuts behave the same in the browser and the desktop app, on macOS, Windows and Linux,
  without stealing keys from text fields, terminals, editors, input methods or screen readers.

## 2. What exists today

Findings from the code on `main` at `62176058`:

1. **Two hard-coded global shortcuts.** One `keydown` listener in `src/renderer/app.tsx`
   (around line 252) opens the command palette on Mod+K and Settings on Mod+, (Mod is Cmd on
   macOS, Ctrl elsewhere). It is silenced while any `dialog[open]` exists. There is no
   other app-wide shortcut.
2. **The same knowledge is copied by hand.** `handleTerminalKeyEvent` in
   `src/renderer/terminal-panel.tsx` (around line 124) lets exactly K and `,` bubble out of
   xterm. `page-tabs.tsx` hard-codes `aria-keyshortcuts="Control+K Meta+K"`.
   `app-commands.ts` builds the `⌘,` / `Ctrl+,` label itself from `navigator.platform`.
   Adding a third shortcut means editing all of these and remembering to.
3. **The palette can show shortcuts but almost never does.** `Command.keys` in
   `src/renderer/overlays.tsx` is a display string only. Settings is the only command
   that sets it (`navigation.ts`, `pageCommands`). Nothing binds a key to a command.
4. **Command ids are not stable.** Palette ids such as `recent-open-${index}` and
   `session-${id}` depend on position or the current run, so they cannot be bound.
5. **Widget keys are scattered and invisible.** Alt+Left/Right reorders tabs
   (`panel-shell.tsx`, Files) and Mission Control panels; Alt+Arrow moves task board cards
   (`project-task-board.tsx`); Enter sends and Shift+Enter breaks a line in the composer
   (`chat-composer.tsx`, required by `UX-2.2.2`); Mod+S saves in the MCP JSON editor
   (`mcp-json-editor.tsx`). These are reasonable, but they are only discoverable through
   tooltips that some of them carry.
6. **No native menu shortcuts.** `src/shell/main.ts` builds the application menu from
   Electron roles (Edit, View, Window) and the tray actions only. No app command has an
   accelerator.
7. **Preferences live in two places.** Appearance settings are in renderer `localStorage`
   under `code60.*` (`app-preferences.ts`); desktop preferences are in `desktop.json` in the
   state folder (`src/application/preferences.ts`).

There is no way to discover all shortcuts, change one, or turn one off.

## 3. Principles

1. **Commands are the unit; shortcuts are data.** Every shortcut is a binding from a key
   sequence to a stable command id. No component writes its own `keydown` handler for an
   app-level action again.
2. **One source of truth for display.** The palette, tooltips, `aria-keyshortcuts`, the
   reference overlay, the settings page and the native menu all read the resolved keymap.
   Nobody formats a shortcut string by hand.
3. **Defaults in code, user changes as a sparse diff.** The user keymap stores only what
   differs from the defaults, so new defaults reach users who never touched them.
4. **Platform neutral.** Bindings are written with `Mod` and resolved per platform in one
   place, never with scattered `navigator.platform` checks.
5. **Typing always wins.** A shortcut without Mod, Ctrl or Alt never fires while focus is in
   a text field, Monaco or a terminal. Shortcuts never fire during input-method composition.
6. **Accessible by construction.** Every single-character shortcut can be remapped or turned
   off (WCAG 2.2, success criterion 2.1.4). Defaults avoid screen reader modifiers (Ctrl+Option
   on macOS, Insert and Caps Lock on Windows) and never take Tab, Shift+Tab or F6.
7. **Interaction conventions are not shortcuts.** Enter to send, arrow keys in lists, Escape to
   dismiss and Alt+Arrow reordering are widget behavior. They are listed for discovery but are
   not rebindable.
8. **Sequences before reserved chords.** Navigation uses two-key sequences such as G then C,
   which work in every browser, instead of chords the browser keeps for itself, such as Mod+1
   to 9. Desktop-only chords remain an extra, never the only way in.
9. **Act on what has focus.** Item actions target the keyboard-focused item, never the item
   under the pointer, so the target is predictable and announced by screen readers.

## 4. Experience

### 4.1 Keyboard Shortcuts settings page

A new Settings child page, **Keyboard Shortcuts**, placed alphabetically between Auto-Approve
and Rules (`UX-1.2.3`). It is a Carbon `DataTable` with a search field:

| Column | Content |
|---|---|
| Command | The command's title, as in the palette |
| Shortcut | Key caps for the current binding, or "None" |
| Where | Everywhere, or the page or panel the binding is limited to |
| Source | Default or Changed |

- **Search** matches command titles. A **Record keys** toggle in the toolbar switches the
  search field to capture a key press and filter to commands bound to it ("what does Mod+J
  do?").
- **Change** (row action, or Enter on a row) opens a small recording field: the next key
  sequence is shown as key caps, Enter saves, Escape cancels. A conflict is shown inline
  before saving: "Mod+B is used by Toggle Sidebar." with **Replace** and **Cancel**.
  Replacing unbinds the other command, and the table shows it as Changed with "None".
- **Remove** unbinds a command. **Reset** restores one row's default.
- The page header **Actions** menu holds Import, Export and, at the bottom as a danger item,
  Reset All Shortcuts, confirmed in a danger modal with focus on Cancel (`UX-1.3.5`).
- A second, read-only section lists widget keys (section 3, principle 7) so the page is the
  complete reference.
- In the browser, a binding that the browser reserves (for example Mod+W, Mod+T, Mod+N,
  Mod+1 to 9) is accepted but marked "Desktop app only", because the page cannot capture it
  there.

### 4.2 Shortcut reference overlay

Mod+/ (and `?` when focus is not in a text field) opens a modal listing the active keymap
grouped like the palette, with a link to the settings page. It reuses the palette's modal and
list styles, and its search field filters by command title or by key (typing "g" lists every
G sequence).

### 4.3 Context-first command palette

When Mod+K opens the palette while an item has focus (a conversation row, a session row, a task
card, a worker), the palette lists that item's actions first under the item's name, then the
app-wide groups. Today `appCommands` only appends the current run's session commands at the
end. With nothing focused, the palette is unchanged.

### 4.4 Single-letter actions on the focused item

When a list item has keyboard focus, single letters act on it, and the same keys are shown in
its context menu and in the palette's item group. Proposed defaults:

| Item | Keys |
|---|---|
| Conversation row (sidebar) | R Rename, E Archive, Enter Open |
| Session row (Sessions table) | Enter Open, S Stop, . Actions menu |
| Task board card | S Status, A Assign, P Priority, Enter Open |
| Worker row | Enter Open, S Stop |

Destructive actions keep their confirmation. Letters never fire while focus is in a text
field, and each one can be removed like any other binding.

### 4.5 Pickers that filter and choose by number

Small pickers opened by a shortcut or from the composer (mode, model, task status, task
priority) filter as you type, and Digit keys 1 to 9 choose the matching visible option. The
number is shown beside each option. This is widget behavior (principle 7), not a binding.

### 4.6 Shortcuts shown everywhere

- The command palette shows the bound keys for every command, read from the keymap.
- Icon buttons whose action has a binding include it in their tooltip ("Settings (⌘,)") and
  in `aria-keyshortcuts`, through one `ShortcutHint` helper.
- On the desktop app, the native application menu gains the main app commands with
  accelerators from the same keymap (phase 4).

### 4.7 Binding saved Commands

Saved prompt Commands (`src/contracts/commands.ts`) appear in the settings table under their
own group, unbound by default. Binding one sends its prompt to the focused chat, as choosing it
from the palette does.

### 4.8 Proposed default keymap

To be checked in phase 1 against browser, operating system and screen reader reserved keys
before shipping. Existing bindings are unchanged. Every default works in the browser; the
desktop-only chords are additional ways to reach the same commands. Plain letters and `/` fire
only outside text fields.

| Command | Default | Notes |
|---|---|---|
| Open command palette | Mod+K | Existing; context-first (4.3) |
| Open Settings | Mod+, | Existing |
| Show keyboard shortcuts | Mod+/ and `?` | |
| New agent session | C | Also Mod+N in the desktop app |
| Focus composer | `/` | |
| Open project | Mod+O | |
| Toggle sidebar | Mod+B | |
| Toggle file panel | Mod+Alt+B | |
| Open terminal | Ctrl+\` | Ctrl on every platform, as in common editors |
| Stop current turn | Mod+. | Only while a turn runs in the focused chat |
| Back, Forward | Mod+[ and Mod+] | Uses `navigation-history.ts` |
| Previous, next conversation | Mod+Alt+Up and Mod+Alt+Down | Sidebar order |

Navigation sequences (press G, release, then the second key within one second):

| Page | Sequence |
|---|---|
| Home | G then H |
| Chat | G then C |
| Files | G then F |
| Search | G then S |
| Projects | G then P |
| Mission Control | G then M |
| Workflows | G then W |
| Scheduled Jobs | G then J |
| Usage | G then U |

Other pages start unbound and can be given a sequence on the settings page. After G is
pressed, a small status hint shows "G" and is announced through a polite live region; Escape
or any key that completes no sequence cancels it.

## 5. Architecture

### 5.1 Contract: `src/contracts/keybindings.ts`

Pure, with zod schemas and no DOM:

- `Chord`: a normalized key plus `mod`, `ctrl`, `alt`, `shift`. `KeySequence`: one or two
  chords, written with a space (`"G C"`, `"Mod+K S"`).
- `parseKeys("Mod+Shift+F")` and `formatKeys(sequence, platform)` for display
  (`⌘⇧F` on macOS, `Ctrl+Shift+F` elsewhere, "G then C" for sequences) and for
  `aria-keyshortcuts`.
- `UserKeymap`: `{ version: 1, bindings: Array<{ command: string; keys: string | null }> }`,
  where `null` removes a default. Unknown command ids are kept, so a keymap written by a newer
  version survives an older one.
- `resolveKeymap(defaults, user)` returns the effective bindings and the conflicts. A prefix
  is a conflict too: binding G alone in a scope where G C exists would make G C unreachable,
  so the settings page reports it like any other clash.

### 5.2 Command registry: `src/renderer/command-registry.ts`

- Each bindable command declares a stable dotted id (`palette.open`, `page.settings`,
  `session.new`, `layout.toggleSidebar`), a title, a group, a scope and its default keys.
- `appCommands` keeps building palette entries, but takes `keys` from the resolved keymap
  instead of setting strings by hand. Dynamic entries (recent projects, session commands)
  stay unbindable and keep their current ids.
- Scopes are a small fixed set rather than an expression language: `global`, `page:<id>`,
  `chat` (a conversation is focused), `item:<kind>` (a conversation row, session row, task
  card or worker has focus) and `modal`. Resolution prefers the most specific active
  scope; a binding marked `allowInModal` is the only kind that fires while a dialog is open,
  which generalizes today's `dialog[open]` check.
- Focusable items publish their kind and id through a `data-command-item` attribute and a
  small item-command provider, so item letters (4.4), the item group at the top of the
  palette (4.3) and the item's context menu all come from one list of actions per kind. The
  existing context menus (Open, Rename, Archive on conversation rows) move onto that list
  rather than being duplicated.

### 5.3 Dispatcher: `useKeybindings`

- One capture-phase `keydown` listener on `window` replaces the listener in `app.tsx`.
- Matching uses `event.key` normalized to the layout, falling back to `event.code` when Alt
  changes the character (Option+letter on macOS), so bindings work on non-US layouts.
- It ignores `event.isComposing`, repeats for non-repeatable commands, and chords without
  Mod, Ctrl or Alt while focus is editable.
- Sequences: a key that starts a sequence in an active scope is held as pending for one
  second. The next key completes it or cancels it; Escape cancels it; a cancelled key is not
  replayed. While pending, the status hint and live region from 4.8 are shown.
- Disabled commands do not run; the dispatcher shows their `reason` as an info toast so the
  key press is not silently lost.
- `terminal-panel.tsx` asks the dispatcher `isAppShortcut(event)` instead of listing K and
  `,`. Monaco instances register the global chords as pass-through so the editor does not
  swallow them; Monaco's own editing keys are out of scope.
- The `navigator.platform` checks in `app-commands.ts` and `terminal-panel.tsx` move into
  one injectable `shortcutPlatform()` helper in the renderer, which makes every test
  deterministic.

### 5.4 Persistence

The user keymap is stored by the backend as `keybindings.json` in the Code60 state folder,
next to `desktop.json`, written with the existing private atomic writer and validated with
the contract schema. An unreadable file is preserved and reported, as
`src/application/preferences.ts` already does for desktop preferences. The renderer reads and
saves it through the bridge, and other open windows update on change. Import and export use
the same JSON format. See decision 1 for the alternative.

### 5.5 Desktop shell

Phase 4 passes the resolved keymap from the renderer to `src/shell` over the existing preload
bridge. The shell adds a Code60 command submenu with accelerators, and each item sends its
command id back to the renderer, so one dispatcher still runs every command. A system-wide
"Show Code60" hotkey through Electron `globalShortcut` is left out (decision 6).

### 5.6 Governance and documentation

- Propose a new `UX-4.3` section in `knowledge/governance/ui-ux-standards.md` for owner
  approval: app shortcuts MUST be registered in the command registry; displayed shortcuts
  MUST come from the keymap; single-character shortcuts MUST be removable; defaults MUST NOT
  take Tab, F6 or screen reader modifiers.
- Update `src/contracts/knowledge.ts` and run `npm run generate:capabilities && npm run kb:check`
  for the new settings page and capability.
- No model-facing text changes, so no prompt eval is needed (`KB-GOV-005`).

## 6. Phases

Each phase is one small pull request.

| Phase | Scope | Visible change |
|---|---|---|
| 0 | Contract, registry and dispatcher. Move Mod+K and Mod+, into the registry; terminal, palette, `aria-keyshortcuts` and tooltips read from it. | None |
| 1 | Reserved-key audit, two-key sequences and the G navigation set, default keymap from section 4.8, context-first palette, searchable reference overlay, keys shown on every palette command. | New shortcuts, palette and overlay |
| 2 | Keyboard Shortcuts settings page, recording (including sequences), conflicts and prefix conflicts, reset, backend persistence, import and export. | Customization |
| 3 | Single-letter actions on focused items, pickers with type-to-filter and number keys, binding saved Commands, page scopes, read-only widget key section. | Power features |
| 4 | Native menu accelerators on the desktop app. | Desktop menus |

## 7. Testing

Following `KB-GOV-002`:

- **Unit:** `parseKeys` and `formatKeys` round trips per platform; `resolveKeymap` defaults,
  overrides, removals and conflicts; matching on US and non-US layouts, Option+letter on
  macOS, composition and repeat; the editable-focus guard; sequence completion, timeout,
  Escape and prefix conflicts, driven by an injected clock rather than elapsed time.
- **Component:** recording a binding, the conflict prompt with Replace and Cancel, Reset,
  Reset All with focus on Cancel, the Desktop app only marker in browser mode; the palette
  lists the focused item's actions first; item letters run the same action as the item's
  context menu; number keys choose picker options after filtering.
- **Integration:** terminal pass-through via `isAppShortcut`; Monaco pass-through; a saved
  keymap survives a reload; an unreadable `keybindings.json` is preserved and reported.
- **End to end (Playwright):** Mod+K opens the palette; a rebound shortcut runs its command
  and the old one no longer does; `?` types into the composer and does not open the overlay;
  G then C opens Chat in the browser, and typing "gc" in the composer does not.
- Tests run with a private `HOME` and state folder (`TEST-1.5` to `TEST-1.7`).

## 8. Risks

- **Taking keys users rely on.** Mitigated by the reserved-key audit, the editable-focus
  guard and the Desktop app only marker.
- **Widgets that swallow keys** (xterm, Monaco, Glide Data Grid). Mitigated by explicit
  pass-through and tests per widget.
- **Keymap drift between registry and display.** Mitigated by deleting every hand-written
  shortcut string in phase 0, and a test that fails if `aria-keyshortcuts` or `keys` is set
  outside the helper.

## 9. Open decisions (recommended defaults)

1. **Where the keymap lives.** Recommended: backend `keybindings.json`, so the browser and
   desktop app share it and it can be backed up. Alternative: `localStorage` like the theme,
   which is less work but is lost per browser profile.
2. **Keymap presets** (for example VS Code or JetBrains). Recommended: not now; offer import
   and export instead.
3. **Sequence timeout.** Recommended: one second, not user-adjustable at first. Revisit if
   users with motor impairments report that it is too short; WCAG 2.2.1 favors an adjustable
   timing.
4. **Single-key shortcuts.** Recommended: plain letters only for the G sequences, `C`, `/`,
   `?` and focused-item actions, all inactive in text fields and all removable.
5. **Hover targeting.** Recommended: no. Item letters act on the keyboard-focused item only
   (principle 9), even though some apps also act on the item under the pointer.
6. **System-wide hotkey to show Code60.** Recommended: out of scope; revisit as an opt-in
   desktop setting.
7. **Rebinding widget keys** (Enter to send, list arrows, picker number keys). Recommended:
   no; they follow `UX-2.2.2` and platform conventions and are shown read-only.
