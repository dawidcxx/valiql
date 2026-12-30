# AGENTS.md

- Use Bun for development. Run `bun install`, `bun run typecheck`, and `bun run build` at the repo root.
- Keep `valiql/common`, `valiql/server`, and `valiql/client` separate placeholders. Keep Valibot a peer dependency.
- Keep the Hono example's app in `example/index.tsx`. It imports the package through its public exports.

## Publishing locally

Use Verdaccio at `http://127.0.0.1:4873/`. Authenticate with `npm login --auth-type=legacy --registry=http://127.0.0.1:4873/` (use `npm adduser` for the first account).

1. Bump the prerelease version in `package.json`.
2. Run `bun run build` and `npm pack --dry-run` to check the JS and declaration files.
3. Run `npm publish --registry=http://127.0.0.1:4873/ --tag dev`.
4. In a consumer, install the exact version from Verdaccio or use `npm install valiql@dev --registry=http://127.0.0.1:4873/`.

Publish to the public npm registry only when explicitly requested.
