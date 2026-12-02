// Fixed release artifacts. Never supplied or selected by browser callers.
import { ACP_ADAPTER_PINS } from "../bridge/index.js";
import type { ProviderArtifact } from "./provider-archive.js";

interface ManagedProviderArchive extends ProviderArtifact {
  /** The executable inside this archive, when it differs from the release's `binary`. */
  binary?: string;
}
export interface ManagedProviderRelease {
  version: string;
  binary: string;
  /** Keyed by host target (`<os>-<arch>`, as `hostPlatform().target` reports it). */
  archives: Record<string, ManagedProviderArchive>;
  /** Why Code60 cannot install this release on a host target it has no archive for, as shown to the user. */
  unavailable?: Record<string, string>;
  adapter?: ProviderArtifact;
}
const NOT_INSTALLED_ON_WINDOWS = (name: string) =>
  `Code60 does not install ${name} on Windows. Install it yourself and Code60 uses the copy on your PATH.`;
/** Why Code60 cannot install a provider on a host target, or null when it can or gives no reason. */
export function providerUnavailableReason(id: string, target: string): string | null {
  const release = PROVIDER_RELEASES[id];
  if (!release || release.archives[target]) return null;
  return release.unavailable?.[target] ?? null;
}
export const PROVIDER_RELEASES: Record<string, ManagedProviderRelease> = {
  copilot: {
    version: "1.0.114",
    binary: "package/copilot",
    archives: {
      "linux-x64": {
        url: "https://registry.npmjs.org/@github/copilot-linux-x64/-/copilot-linux-x64-1.0.114.tgz",
        integrity:
          "sha512-gHnINm9ffFqz+G19cQUqRe3lsTAQO3Tbdj7r7Bx1ktZvC5X6iXd/nfo1DRTj9magb52aGRiuwB3yvD1lkW68xQ==",
      },
      "darwin-arm64": {
        url: "https://registry.npmjs.org/@github/copilot-darwin-arm64/-/copilot-darwin-arm64-1.0.114.tgz",
        integrity:
          "sha512-Mw47DTwMNDG0bb4t1rVu7S+ekdThIGGitpG28/wGpACZ0lFhYnpNEoSJ7hHBM3oix4b/w6+ZcmxE9J9MngsR9Q==",
      },
      "win32-x64": {
        url: "https://registry.npmjs.org/@github/copilot-win32-x64/-/copilot-win32-x64-1.0.114.tgz",
        integrity:
          "sha512-yAVpmoYDd9wy9C+zTpx+J1378J3a/aTKXm5jRvHhe8OVsYSt3fG7BiRfHT5T4NwLBkJnrlJaLNe0LOsVPdqwRA==",
        binary: "package/copilot.exe",
      },
      "win32-arm64": {
        url: "https://registry.npmjs.org/@github/copilot-win32-arm64/-/copilot-win32-arm64-1.0.114.tgz",
        integrity:
          "sha512-xPFBZYeGUDcaP0Ve48vhIk9dZLWmmpdztY6fgc3+vNAJ7njdFZkUvejjAmNUCFLRhC06PPMAKbPCJY0/7Xq+2Q==",
        binary: "package/copilot.exe",
      },
    },
  },
  claude: {
    version: "2.1.331",
    binary: "package/claude",
    archives: {
      "linux-x64": {
        url: "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.331.tgz",
        integrity:
          "sha512-IpvZ9c/NopO/sr8ThWLVAUDXVAFT3auLWrhbR6wq1dgkuJfZYdTtoXf6GajE5KL9R58iTt/86OPXrJAsM4+l8g==",
      },
      "darwin-arm64": {
        url: "https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.331.tgz",
        integrity:
          "sha512-SVQmG05M7G/Lrbr3qUXDQXaV6+jEHudR9rSdsGjM0/zBjbZJh/mC812DwT3rHCA8rGlPC+HLfTwbvqmNQWNJZw==",
      },
      "win32-x64": {
        url: "https://registry.npmjs.org/@anthropic-ai/claude-code-win32-x64/-/claude-code-win32-x64-2.1.331.tgz",
        integrity:
          "sha512-bCT94qVLXKzQTofnw8UuAYU95C7rt6oS38Nr1cZfNc/eX+iZhG1oEvAwgmc9nsPf2QhP2Z93uT6bu3cY5Cw7Bw==",
        binary: "package/claude.exe",
      },
      "win32-arm64": {
        url: "https://registry.npmjs.org/@anthropic-ai/claude-code-win32-arm64/-/claude-code-win32-arm64-2.1.331.tgz",
        integrity:
          "sha512-rhk1ZSjovZftD9dQr02X/FiMNh/xHzMSYZMQ1d4xfwCC0Isa4OlUaLjaU83AAFvmaALpg7usjEYYho3PFy0zLg==",
        binary: "package/claude.exe",
      },
    },
    adapter: {
      // The integrity below must match this pinned version; update both together.
      url: `https://registry.npmjs.org/${ACP_ADAPTER_PINS.claude.package}/-/claude-agent-acp-${ACP_ADAPTER_PINS.claude.version}.tgz`,
      integrity:
        "sha512-zIPjFWEU4yit7NHSMFk3W8Coh05GP+S5YLMXZB+t4YF+oQMfxRS+WXWSKnUgWPMsS0BUQnEHTurAgHsgWBiHPQ==",
    },
  },
  droid: {
    version: "1.18.0",
    binary: "package/bin/droid",
    archives: {
      "linux-x64": {
        url: "https://registry.npmjs.org/@factory/cli-linux-x64-baseline/-/cli-linux-x64-baseline-1.18.0.tgz",
        integrity:
          "sha512-YqFPOSRHP9kB0Wtbd/+g/x1eMvgLwMneck45NfIJ/D6AjFl22bVYUW19mlTFaybMTQckWLZZK7PP3qXypUQZOA==",
      },
      "darwin-arm64": {
        url: "https://registry.npmjs.org/@factory/cli-darwin-arm64/-/cli-darwin-arm64-1.18.0.tgz",
        integrity:
          "sha512-zTtXd8N1mbnnLTjxgUvjn15LBWY5KwmCNrsMGqU9PlHD8DeVckYDunc+bRXxncWOsQiROieI7ZfSjNTiku2SGw==",
      },
      "win32-x64": {
        url: "https://registry.npmjs.org/@factory/cli-win32-x64-baseline/-/cli-win32-x64-baseline-1.18.0.tgz",
        integrity:
          "sha512-kdcujiXNdVq43fAA357aNy7eeLY60kbyGt6UGdJqqc3WGleyAKOznT0+53uTHae228E5KOoL/e2S9xWjHVoNfw==",
        binary: "package/bin/droid.exe",
      },
      "win32-arm64": {
        url: "https://registry.npmjs.org/@factory/cli-win32-arm64/-/cli-win32-arm64-1.18.0.tgz",
        integrity:
          "sha512-lFMgq0q9GMpguf81MpsASPxBiI/dev1yFTfYjYCJH3wy1sP50fuRZrNNR8xbwPhouWGXtPRyAehzSEcw91zWlA==",
        binary: "package/bin/droid.exe",
      },
    },
  },
  opencode: {
    version: "1.19.6",
    binary: "package/bin/opencode",
    archives: {
      "linux-x64": {
        url: "https://registry.npmjs.org/opencode-linux-x64-baseline/-/opencode-linux-x64-baseline-1.19.6.tgz",
        integrity:
          "sha512-514i1cj8ZGcgQKXg3EqAe2YVV5ID7EK3u6LuIqsSPhpVnWDwWjiJejYzhOWHbRMYpfbVbt6DHabs9BUbwHn7zg==",
      },
      "darwin-arm64": {
        url: "https://registry.npmjs.org/opencode-darwin-arm64/-/opencode-darwin-arm64-1.19.6.tgz",
        integrity:
          "sha512-GZjEsOTlr/e8fUF+lsFtTJGNIyHfUZcN9+iN6uXAbsH6t1PJABZrWE+5Lu2raX7g/EUXXCCB9NJ9L0AyMcWkKA==",
      },
      "win32-x64": {
        url: "https://registry.npmjs.org/opencode-windows-x64-baseline/-/opencode-windows-x64-baseline-1.19.6.tgz",
        integrity:
          "sha512-oUE9xI2iSucbdg4agPyQZeEpR3Ma06I2cchvWi6tUujSFAiLj4WjkYfMSxNRjIwOkVhDQ3Sh840bweMzRTExNg==",
        binary: "package/bin/opencode.exe",
      },
      "win32-arm64": {
        url: "https://registry.npmjs.org/opencode-windows-arm64/-/opencode-windows-arm64-1.19.6.tgz",
        integrity:
          "sha512-vs0YKh09rQyDcr5bro3WL3MewGVT5EuPr990RtJFMk7o1fmUeGHAMlpMn42m50GsQpBEjRhG6JWbP5QEp7Mpvw==",
        binary: "package/bin/opencode.exe",
      },
    },
  },
  antigravity: {
    version: "1.5.15",
    binary: "antigravity",
    archives: {
      "darwin-arm64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.15-5514532022517760/darwin-arm/cli_mac_arm64.tar.gz",
        integrity:
          "sha512-sDqEHrOim+kYpmlgt3X2jtTzvMAvM5YhMbu8JsRuqYPOrGyDKtRu/RHXPZosuX30qyTUvJLuR9PV7Oe42LYSNQ==",
      },
      "linux-x64": {
        url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.15-5514532022517760/linux-x64/cli_linux_x64.tar.gz",
        integrity:
          "sha512-rz8L5YuEdZQNefmr6hnnYuzD0mXqn1bP+N2AXie6KZtEowWnlQSn/+br36KaKUxW7cTK7Rh1mQv68v7xUI7IsA==",
      },
    },
    unavailable: {
      "win32-x64": NOT_INSTALLED_ON_WINDOWS("Antigravity"),
      "win32-arm64": NOT_INSTALLED_ON_WINDOWS("Antigravity"),
    },
  },
  kiro: {
    version: "3.5.0",
    binary: "kirocli/bin/kiro-cli",
    archives: {
      "linux-x64": {
        url: "https://prod.download.cli.kiro.dev/stable/3.5.0/kirocli-x86_64-linux.tar.gz",
        integrity: "sha256-mPAWt0azQtgzeg6TfKvsw4EDfi6SDqD/quZJ5R71nU4=",
      },
      "darwin-arm64": {
        url: "https://prod.download.cli.kiro.dev/stable/3.5.0/kirocli-universal-darwin.tar.gz",
        integrity: "sha256-byb1H+iy8m2wWORa0tT4vOd6SRZ7J9otzmcClSo2MNs=",
      },
    },
    unavailable: {
      "win32-x64": NOT_INSTALLED_ON_WINDOWS("Kiro"),
      "win32-arm64": NOT_INSTALLED_ON_WINDOWS("Kiro"),
    },
  },
};
