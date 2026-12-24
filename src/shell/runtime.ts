import { isAbsolute, join } from "node:path";

/** Where the shell finds the backend it supervises. */
export interface BackendRuntime {
  /** The Node.js executable the backend runs on. Never Electron's own. */
  node: string;
  /** The backend entry point. */
  entry: string;
  /** Working directory for the backend. */
  cwd: string;
  /** The application icon. */
  icon: string;
  /** The menu bar (tray) icon. */
  trayIcon: string;
}

export interface RuntimeInputs {
  /** Whether this is an installed package, as opposed to a source checkout. */
  packaged: boolean;
  /** The package's resources directory (`process.resourcesPath`). */
  resourcesPath: string;
  /** The source checkout root, used only when not packaged. */
  sourceRoot: string;
  env: Readonly<NodeJS.ProcessEnv>;
  /** File name of the Node.js executable on this operating system. */
  nodeExecutable?: string;
  /** File name of the application icon on this operating system. */
  iconFile?: string;
  /** File name of the menu bar (tray) icon on this operating system; the application icon by default. */
  trayIconFile?: string;
}

/** Asks the Code60 that is already running to quit: `Code60 --quit`. */
export const QUIT_SWITCH = "--quit";

/**
 * Whether a command line asks Code60 to quit. A second launch hands its command line to the
 * running instance, so installers, uninstallers and scripts can stop Code60 and its backend
 * cleanly without a window, a signal or a forced kill. The first entry is the program itself.
 */
export function quitRequested(argv: readonly string[]): boolean {
  return argv.slice(1).includes(QUIT_SWITCH);
}

/**
 * A package carries its own pinned Node.js and backend tree beside the shell. A source checkout runs the built backend with the Node.js named by `CODE60_SHELL_NODE`,
 * which the development launcher sets; there is no search of the user's path.
 */
export function resolveBackendRuntime(inputs: RuntimeInputs): BackendRuntime {
  const executable = inputs.nodeExecutable ?? "node";
  const icon = inputs.iconFile ?? "icon.png";
  const trayIcon = inputs.trayIconFile ?? icon;
  if (inputs.packaged) {
    const backend = join(inputs.resourcesPath, "backend");
    return {
      node: join(inputs.resourcesPath, "node", "bin", executable),
      entry: join(backend, "dist", "gateway", "main.js"),
      cwd: backend,
      icon: join(inputs.resourcesPath, icon),
      trayIcon: join(inputs.resourcesPath, trayIcon),
    };
  }
  const node = inputs.env.CODE60_SHELL_NODE;
  if (!node || !isAbsolute(node) || node.includes("\0"))
    throw new Error("Set CODE60_SHELL_NODE to an absolute Node.js path, or use npm run shell.");
  return {
    node,
    entry: join(inputs.sourceRoot, "dist", "gateway", "main.js"),
    cwd: inputs.sourceRoot,
    icon: join(inputs.sourceRoot, "packaging", icon),
    trayIcon: join(inputs.sourceRoot, "packaging", trayIcon),
  };
}

/** Variables the backend must not inherit from the shell process. */
const SHELL_ONLY = /^(?:ELECTRON_|CODE60_SHELL_|CHROME_|GOOGLE_API_KEY$|NODE_OPTIONS$)/;

/** The backend's environment: the shell's, without the variables that only concern Electron. */
export function backendEnvironment(env: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env))
    if (value !== undefined && !SHELL_ONLY.test(name)) result[name] = value;
  return result;
}
