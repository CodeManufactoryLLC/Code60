// Authenticode signing for the Windows desktop package (KB-ARCH-011). The signer is chosen by the
// environment, so the build is the same whether it signs with a throwaway certificate in CI, a
// certificate file, or a hosted signing service, and an unsigned build needs no configuration.
//
//   CODE60_SIGN_MODE            none (default) | store | pfx | trusted-signing
//   CODE60_SIGN_THUMBPRINT      store: SHA-1 thumbprint of a certificate in Cert:\CurrentUser\My
//   CODE60_SIGN_PFX             pfx: path to the certificate file
//   CODE60_SIGN_PFX_PASSWORD    pfx: its password; read by PowerShell from the environment only
//   CODE60_SIGN_TIMESTAMP_URL   store, pfx: RFC 3161 timestamp server (optional for test signing)
//   CODE60_SIGN_ENDPOINT, CODE60_SIGN_ACCOUNT, CODE60_SIGN_PROFILE
//                               trusted-signing: the Azure Trusted Signing account to sign with
//
// No secret is ever placed on a command line: PowerShell reads the file to sign, and every
// setting above, from its environment.
import { execFile } from "node:child_process";
import { open, readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const SIGN_BUDGET_MS = 300_000;
const SIGN_ATTEMPTS = 3;
/** Program files Windows checks a signature on. */
const SIGNABLE = /\.(?:exe|dll|node)$/i;

/** Whether a file is a Windows program: add-ons built for other systems share the extension. */
async function windowsProgram(path) {
  const file = await open(path, "r");
  try {
    const { bytesRead, buffer } = await file.read(Buffer.alloc(2), 0, 2, 0);
    return bytesRead === 2 && buffer.toString("latin1") === "MZ";
  } finally {
    await file.close();
  }
}

const required = (env, name) => {
  const value = env[name];
  if (!value)
    throw new Error(`${name} is required when CODE60_SIGN_MODE is ${env.CODE60_SIGN_MODE}`);
  return value;
};

/** The signer the environment asks for. Unknown modes and missing settings are errors. */
export function signerFromEnvironment(env = process.env) {
  const mode = env.CODE60_SIGN_MODE || "none";
  const timestampUrl = env.CODE60_SIGN_TIMESTAMP_URL || null;
  if (timestampUrl && !/^https?:\/\/[\w.-]+(?::\d+)?(?:\/[\w./-]*)?$/.test(timestampUrl))
    throw new Error("CODE60_SIGN_TIMESTAMP_URL must be a plain http or https address");
  if (mode === "none") return { kind: "none" };
  if (mode === "store") {
    const thumbprint = required(env, "CODE60_SIGN_THUMBPRINT").toUpperCase();
    if (!/^[0-9A-F]{40}$/.test(thumbprint))
      throw new Error("CODE60_SIGN_THUMBPRINT must be a 40-digit SHA-1 thumbprint");
    return { kind: "store", thumbprint, timestampUrl };
  }
  if (mode === "pfx") {
    const file = required(env, "CODE60_SIGN_PFX");
    if (!isAbsolute(file)) throw new Error("CODE60_SIGN_PFX must be an absolute path");
    required(env, "CODE60_SIGN_PFX_PASSWORD");
    return { kind: "pfx", file, timestampUrl };
  }
  if (mode === "trusted-signing") {
    const endpoint = required(env, "CODE60_SIGN_ENDPOINT");
    if (!/^https:\/\/[\w.-]+\/?$/.test(endpoint))
      throw new Error("CODE60_SIGN_ENDPOINT must be an https address");
    return {
      kind: "trusted-signing",
      endpoint,
      account: required(env, "CODE60_SIGN_ACCOUNT"),
      profile: required(env, "CODE60_SIGN_PROFILE"),
    };
  }
  throw new Error(`Unknown CODE60_SIGN_MODE: ${mode}`);
}

const VERIFY = [
  "$s = Get-AuthenticodeSignature -LiteralPath $env:CODE60_SIGN_FILE",
  "if ($s.Status -ne 'Valid') { throw \"The signature on $env:CODE60_SIGN_FILE is $($s.Status)\" }",
];
const TIMESTAMP =
  "$t = @{}; if ($env:CODE60_SIGN_TIMESTAMP_URL) { $t.TimestampServer = $env:CODE60_SIGN_TIMESTAMP_URL }";
const SCRIPTS = {
  store: [
    "$c = Get-Item -LiteralPath (Join-Path 'Cert:\\CurrentUser\\My' $env:CODE60_SIGN_THUMBPRINT)",
    TIMESTAMP,
    "Set-AuthenticodeSignature -LiteralPath $env:CODE60_SIGN_FILE -Certificate $c -HashAlgorithm SHA256 @t | Out-Null",
    ...VERIFY,
  ],
  pfx: [
    "$p = ConvertTo-SecureString -String $env:CODE60_SIGN_PFX_PASSWORD -AsPlainText -Force",
    "$c = Get-PfxCertificate -LiteralPath $env:CODE60_SIGN_PFX -Password $p",
    TIMESTAMP,
    "Set-AuthenticodeSignature -LiteralPath $env:CODE60_SIGN_FILE -Certificate $c -HashAlgorithm SHA256 @t | Out-Null",
    ...VERIFY,
  ],
  "trusted-signing": [
    "Invoke-TrustedSigning -Endpoint $env:CODE60_SIGN_ENDPOINT -CodeSigningAccountName $env:CODE60_SIGN_ACCOUNT -CertificateProfileName $env:CODE60_SIGN_PROFILE -Files $env:CODE60_SIGN_FILE -FileDigest SHA256 -TimestampRfc3161 'http://timestamp.acs.microsoft.com' -TimestampDigest SHA256",
    ...VERIFY,
  ],
};

/**
 * The PowerShell invocation that signs `file` and then checks that Windows accepts the result.
 * Pure, so tests can pin it; null for the signer that signs nothing.
 */
export function signCommand(signer, file, env = process.env) {
  if (signer.kind === "none") return null;
  if (!isAbsolute(file) || file.includes("\0")) throw new Error("Signing needs an absolute path");
  const powershell = join(
    env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return {
    file: signer.kind === "pfx" || signer.kind === "trusted-signing" ? "pwsh.exe" : powershell,
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference = 'Stop'; ${SCRIPTS[signer.kind].join("; ")}`,
    ],
    env: {
      // A module path inherited from another PowerShell edition stops this one loading its own
      // security module, so each PowerShell works out its own.
      ...Object.fromEntries(
        Object.entries(env).filter(([name]) => name.toLowerCase() !== "psmodulepath"),
      ),
      CODE60_SIGN_FILE: file,
      ...(signer.thumbprint ? { CODE60_SIGN_THUMBPRINT: signer.thumbprint } : {}),
      ...(signer.timestampUrl ? { CODE60_SIGN_TIMESTAMP_URL: signer.timestampUrl } : {}),
    },
  };
}

/** Signs one file, or does nothing with the signer that signs nothing. */
export async function signFile(signer, file, { env = process.env, run = execute } = {}) {
  const command = signCommand(signer, file, env);
  if (!command) return false;
  // A scanner can hold a file for a moment after it is written. Signing again is harmless: it
  // replaces the signature, and the command ends by checking the result.
  for (let attempt = 1; ; attempt++) {
    try {
      await run(command.file, command.args, {
        env: command.env,
        timeout: SIGN_BUDGET_MS,
        windowsHide: true,
        maxBuffer: 2 * 1024 ** 2,
      });
      return true;
    } catch (error) {
      if (attempt >= SIGN_ATTEMPTS) throw error;
    }
  }
}

/** What Windows says about a file's signature: its status and, when valid, its publisher. */
export async function signatureOf(file, { env = process.env, run = execute } = {}) {
  const command = signCommand({ kind: "store", thumbprint: "0".repeat(40) }, file, env);
  const { stdout } = await run(
    command.file,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$s = Get-AuthenticodeSignature -LiteralPath $env:CODE60_SIGN_FILE; \"$($s.Status)\"; if ($s.SignerCertificate) { $s.SignerCertificate.GetNameInfo('SimpleName', $false) }",
    ],
    { env: command.env, timeout: SIGN_BUDGET_MS, windowsHide: true },
  );
  const [status = "", publisher = ""] = stdout.split(/\r?\n/).map((line) => line.trim());
  return { status, publisher: status === "Valid" && publisher ? publisher : null };
}

/** Every Windows program file under `root`, in a stable order. */
export async function signableFiles(root) {
  const files = [];
  async function walk(directory) {
    for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(directory, item.name);
      if (item.isDirectory()) await walk(path);
      else if (item.isFile() && SIGNABLE.test(item.name) && (await windowsProgram(path)))
        files.push(path);
    }
  }
  await walk(root);
  return files;
}

/**
 * Signs every program file under `root` that does not already carry a signature Windows accepts.
 * Files signed by their own publisher, such as the bundled Node.js, keep that signature.
 */
export async function signTree(signer, root, options = {}) {
  if (signer.kind === "none") return { signed: [], kept: [] };
  const signed = [];
  const kept = [];
  for (const file of await signableFiles(root)) {
    if ((await signatureOf(file, options)).status === "Valid") kept.push(file);
    else {
      await signFile(signer, file, options);
      signed.push(file);
    }
  }
  return { signed, kept };
}
