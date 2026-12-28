# Contributing to EdgeRelay

Thanks for considering contributing to **EdgeRelay**! Contributions of bug fixes, tests, documentation, and protocol improvements are welcome.

## Development Setup

```bash
git clone https://github.com/<your-org>/EdgeRelay.git
cd EdgeRelay
npm ci
```

## Common Scripts

| Command | Description |
| :--- | :--- |
| `npm run standalone` | Start the zero-card standalone Node.js relay |
| `npm run build` | Syntax check standalone server and web demo bundle |
| `npm run build:demo` | Rebuild `examples/web-demo/bundle.js` |
| `npm run lint` | Run Biome linter across packages and demo |
| `npm run format` | Format code with Biome |
| `npm run typecheck` | Run TypeScript strict check across all 4 packages |
| `npm test` | Run core & client unit/integration tests |
| `npm run test:server` | Run server Vitest suite |
| `npm run test:e2e` | Run real two-context Chrome Playwright E2E tests |

## Making Changes

1. Create a feature or fix branch from `main` (e.g. `fix/short-description` or `feat/short-description`).
2. Write tests reproducing the bug or covering the new behavior.
3. Keep changes minimal and focused — one logical fix per commit using Conventional Commits (`fix(server): ...`, `feat(client): ...`, `docs: ...`).
4. Ensure `npm run lint`, `npm run typecheck`, `npm test`, and `npm run test:server` all pass before opening a Pull Request.

## Security Issues

Please do **not** report security vulnerabilities in public issues. See [SECURITY.md](./SECURITY.md).
