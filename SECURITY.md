# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via GitHub Security Advisories (the **Security → Report a vulnerability** tab on this repository), or contact the maintainers directly if you have an advisory channel listed on the repository profile.

Include:
- A clear description of the issue and its potential impact.
- Minimal reproduction steps or a proof-of-concept test.
- Affected package(s) (`@edgerelay/core`, `@edgerelay/server`, `@edgerelay/client`, `@edgerelay/react`) and version/commit.

We aim to acknowledge reports promptly and coordinate a fix before public disclosure.

## Self-Hosting Responsibility

> **You host it, you are responsible for it. Set `AUTH_SECRET` if your relay is public.**

- EdgeRelay is open-source software; maintainers do **not** operate a hosted relay service.
- **Standalone relay (`@edgerelay/server` `standalone.ts`)**: When `AUTH_SECRET` is set, WebSocket upgrades require an `Authorization: Bearer <secret>` header (validated in constant time). URL query-string tokens are **rejected** so secrets are never leaked into HTTP access logs. When unset, the relay stays open and prints a startup warning.
- **Cloudflare Worker (`worker.ts`)**: Set `AUTH_SECRET` via `wrangler secret put AUTH_SECRET` and restrict `ALLOWED_ORIGINS` for public deployments.
- **End-to-end encryption**: Every user generates a persistent non-extractable ECDH P-256 identity key pair stored locally in IndexedDB. Safety fingerprints are derived strictly from both peers' long-term identity public keys (Trust On First Use). Listen to `client.onSafetyNumberChanged(...)` to warn users if a peer's identity key changes.
