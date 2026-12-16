# Shell

The Electron desktop shell (`SEC-1.6.*`): a window, a tray and a supervisor around
the unchanged backend. It is the only module that may import `electron`, and it may depend only on
`platform`.

- No application logic lives here. The shell knows whether a backend answers and at what address;
  it holds no project, run, provider or credential data.
- Reach the backend only through `requestBackendManagement` (the private management protocol the
  CLI uses). Do not add IPC channels, a preload script or a second control path.
- The window loads only the backend's own origin. Every navigation, redirect, new window and
  permission request goes through `navigation.ts`; change the policy there, with tests.
- The backend runs on the packaged Node.js (`runtime.ts`), never on Electron's. Keep Electron's
  environment variables out of the backend's environment.
- Alerts reach the user through `attention.ts` (`SEC-1.6.11`): the shell reads the backend's
  `attention` management action, already reduced to the user's notification detail, and shows
  system notifications, the badge and tray status. Keep that summary in memory only; never log,
  store or send it to dev telemetry. A click opens the window at `#alert=<id>` on its own origin.
- Closing the window hides it. Only Quit stops the backend, and only a backend this shell started.
- `main.ts` is Electron glue with no unit tests: keep every decision in the other files, which are
  pure and tested. `main.ts` is pinned by `test/shell-hardening.test.ts` and exercised by
  `npm run test:shell` (from source) and `npm run test:desktop` (packaged).
- Starting at login is opt-in. Linux writes an XDG autostart entry through the host platform port;
  macOS uses its own login-item service.
- Operating-system differences belong in `src/platform`, behind the host platform port.
- Updates (`SEC-4.4`): every decision is in `updater.ts`; `main.ts` only supplies its ports and
  is the one file that may import `electron-updater`. Nothing downloads or installs unless the
  user asks. The only check the user does not start each time is the opt-in daily one, whose
  choice lives in the shell's own preferences (`preferences.ts`); it reads release metadata only.
  The feed and metadata key come from `update-policy.json` inside the application archive
  (`scripts/package-desktop.mjs`), never from a setting. On Windows the publisher an update must
  carry is read from the running program's own signature.
  `npm run test:desktop:update` takes an earlier AppImage through refused and genuine updates.
