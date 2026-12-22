# Security

Code60 runs coding agents on your machine with your user account's operating-system permissions. It does not sandbox them. See the [Permissions and Sandboxing FAQ](knowledge/reference/faq/permissions-and-sandboxing.md) and the [Security Measures and Secrets FAQ](knowledge/reference/faq/security-and-secrets.md).

## Reporting a vulnerability

Email [support@code60.dev](mailto:support@code60.dev). Please do not open a public issue or publish exploit details before disclosure is coordinated with us.

Include the affected version, platform, steps to reproduce, potential impact and a minimal example where you can. Leave out credentials, private prompts and other sensitive data. We aim to acknowledge reports within five business days; this is a target, not a promised fix date.

Only the latest release is sure to receive security fixes.

## Automated scans

The **Security review** workflow (`.github/workflows/security-review.yml`) runs CodeQL, a lockfile dependency audit and a secret scan. To run the last two locally:

```sh
npm audit --package-lock-only --ignore-scripts --include=dev --audit-level=high
npm run scan:secrets
```
