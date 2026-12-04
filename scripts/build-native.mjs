import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Builds the native helper for the operating system this runs on (KB-ARCH-009 section 2.4):
// the POSIX PTY helper on macOS and Linux, the Windows host helper on Windows. Each is a
// standalone executable in dist/platform, rebuilt only when its source is newer.
const root = fileURLToPath(new URL("..", import.meta.url));

function isFresh(target, input, mode) {
  try {
    accessSync(target, mode);
    return statSync(target).mtimeMs >= statSync(input).mtimeMs;
  } catch {
    return false;
  }
}

function buildPosix() {
  const source = join(root, "native", "posix", "code60-pty.c");
  const output = join(root, "dist", "platform", "code60-pty");
  if (isFresh(output, source, constants.X_OK)) return;
  let compiler;
  for (const candidate of ["cc", "clang", "gcc"]) {
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore", timeout: 5_000 });
      compiler = candidate;
      break;
    } catch {
      // Try next C compiler.
    }
  }
  if (!compiler)
    throw new Error(
      "A C compiler (cc, clang, or gcc) is required to build the POSIX PTY helper native/posix/code60-pty.c",
    );
  mkdirSync(dirname(output), { recursive: true });
  const flags = ["-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", source, "-o", output];
  if (process.platform === "linux") flags.push("-lutil");
  execFileSync(compiler, flags, { stdio: "inherit", timeout: 60_000 });
}

/** The highest version-named entry of a directory: MSVC toolsets and Windows SDKs. */
function newest(directory) {
  const entries = readdirSync(directory).filter((name) => /^\d+(?:\.\d+)+$/.test(name));
  if (entries.length === 0) throw new Error(`Nothing versioned in ${directory}`);
  return entries.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
}

function buildWindows() {
  const source = join(root, "native", "windows", "code60-host.cpp");
  const output = join(root, "dist", "platform", "code60-host.exe");
  if (isFresh(output, source, constants.F_OK)) return;
  const arch = process.arch;
  if (arch !== "x64" && arch !== "arm64")
    throw new Error("The Windows host helper is built for x64 and arm64 only");
  const programFiles = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const vswhere = join(programFiles, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const toolset =
    arch === "arm64"
      ? "Microsoft.VisualStudio.Component.VC.Tools.ARM64"
      : "Microsoft.VisualStudio.Component.VC.Tools.x86.x64";
  let installation = "";
  try {
    installation = execFileSync(
      vswhere,
      ["-latest", "-products", "*", "-requires", toolset, "-property", "installationPath"],
      { encoding: "utf8", windowsHide: true, timeout: 10_000 },
    ).trim();
  } catch {
    // Reported below with the fix.
  }
  if (!installation)
    throw new Error(
      `Install Microsoft C++ Build Tools with the ${arch} compiler and a Windows 10 or 11 SDK to build native/windows/code60-host.cpp`,
    );
  const msvc = join(installation, "VC", "Tools", "MSVC");
  const compiler = join(msvc, newest(msvc));
  const host = process.arch === "arm64" ? "Hostarm64" : "Hostx64";
  const cl = join(compiler, "bin", host, arch, "cl.exe");
  if (!existsSync(cl)) throw new Error(`The MSVC ${arch} compiler is missing: ${cl}`);
  const kits = join(programFiles, "Windows Kits", "10");
  const sdk = newest(join(kits, "Include"));
  const objects = mkdtempSync(join(tmpdir(), "code60-host-build-"));
  try {
    mkdirSync(dirname(output), { recursive: true });
    execFileSync(
      cl,
      [
        "/nologo",
        "/std:c++20",
        "/EHsc",
        "/W4",
        "/WX",
        "/utf-8",
        "/O2",
        "/MT",
        "/guard:cf",
        "/DUNICODE",
        "/D_UNICODE",
        "/D_WIN32_WINNT=0x0A00",
        `/I${join(compiler, "include")}`,
        ...["ucrt", "shared", "um"].map((name) => `/I${join(kits, "Include", sdk, name)}`),
        source,
        `/Fo${join(objects, "code60-host.obj")}`,
        `/Fe${output}`,
        "/link",
        "/DYNAMICBASE",
        "/NXCOMPAT",
        "/guard:cf",
        `/LIBPATH:${join(compiler, "lib", arch)}`,
        ...["ucrt", "um"].map((name) => `/LIBPATH:${join(kits, "Lib", sdk, name, arch)}`),
        "advapi32.lib",
      ],
      { cwd: objects, stdio: "inherit", windowsHide: true, timeout: 120_000 },
    );
  } finally {
    rmSync(objects, { recursive: true, force: true });
  }
}

if (process.platform === "win32") buildWindows();
else if (process.platform === "darwin" || process.platform === "linux") buildPosix();
else throw new Error(`No native helper for ${process.platform}`);
