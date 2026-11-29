# Contributing

## Development

Use Node.js 24 and npm. Tooling supports Node.js 22.12+, 24, and 26+. The ESM
library targets ES2022 without Node.js globals or types; other runtimes are not
tested yet.

```sh
npm ci
npm run check
```

| Command                           | Purpose                                              |
| --------------------------------- | ---------------------------------------------------- |
| `npm run check`                   | Biome, type checking, coverage, and a clean build    |
| `npm run build`                   | JavaScript, declarations, and source maps in `dist/` |
| `npm run lint:fix`                | Safe Biome fixes and formatting                      |
| `npm run typecheck`               | Check source, tests, and configuration               |
| `npm test` / `npm run test:watch` | Run once / watch                                     |
| `npm run test:coverage`           | Terminal, HTML, and LCOV reports                     |
| `npm pack --dry-run`              | Run checks and inspect package contents              |

CI checks Node.js 22, 24, and 26. Tests use embedded SurrealDB, without Docker,
credentials, a database server, or a network connection. The acceptance fixture
combines the supported features, checks deterministic SQL, round-trips valid
parsed data, and verifies representative values rejected by both systems.

## Releases

Push Conventional Commits to `main`. After the Node.js 22, 24, and 26 checks
pass, GitHub Actions uses semantic-release to publish to npm through trusted
publishing (OIDC), create a GitHub release and tag, and commit the package version.
No npm token is needed. Published packages include build provenance linking them
to this repository and workflow. `fix:` publishes a patch, `feat:` a minor, and
`BREAKING CHANGE:` a major; documentation and maintenance commits do not release.
Do not bump versions or create release tags manually. The Release workflow can
also be started manually to retry a failed run.

The npm trusted publisher must authorize `jasny/zod-to-surreal`, workflow
`publish.yml`, with publish permission. A new publisher must complete its first
publication within two days.
