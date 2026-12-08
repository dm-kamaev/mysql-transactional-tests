# AGENTS.md

Patches `mysql`/`mysql2` drivers so each test runs in a transaction that rolls back afterwards. Published entry points are the build output `mysql/`, `mysql2/` and `prisma/` (built from `src/mysql`, `src/mysql2`, `src/prisma`, with shared code in `src/core` compiled to `core/` which both driver entries require; gitignored — the `prepare` script compiles them on install/publish, never commit them). The `prisma` entry is a Prisma 7 driver adapter that delegates to the patched `mysql2` driver.

## Commands (Makefile)

- `make test` — jest (needs a running MySQL, see below; runs `prisma generate` first)
- `make lint` / `make lint_fix` — eslint over `src/ test/`
- `make check_ts` — `tsc --noEmit`
- `make test_coverage` — jest with coverage
- `make build` — lint + compile `mysql/`, `mysql2/`, `prisma/` and shared `core/` (run after any `src/` change; output is gitignored)
- `make ci` — lint, typecheck, coverage, build (swaps in `test/mysql.config.ci.json`; CI only)

## Test database

Tests need MySQL matching `test/mysql.config.json` (gitignored — never commit it; see `test/mysql.config.example.json`). Defaults: `127.0.0.1:3307`, user `root`, database `Fi_analyze`.

- Root must use `mysql_native_password` — the `mysql` driver cannot do `caching_sha2_password`. Start with `mysql:8.0 --default-authentication-plugin=mysql_native_password`.
- Load `test/migration.sql` — it hardcodes the `Test.` schema prefix, substitute your config's database name if different:

```sh
docker run -d --name mtt-mysql -e MYSQL_ROOT_PASSWORD=<pw> -e MYSQL_DATABASE=<db> -p 3307:3306 mysql:8.0 --default-authentication-plugin=mysql_native_password
sed "s/\bTest\./<db>./g" test/migration.sql | docker exec -i mtt-mysql mysql -uroot -p<pw> <db>
```

## Prisma tests

- Schema: `test/prisma/schema.prisma`, generated client lands in `test/prisma/generated` (gitignored; `make prisma_generate` is wired into `make test`/`test_coverage`).
- `test/migration.sql` also creates `types_demo` for the Prisma column-type round-trip test. Don't assert row counts of `types_demo` in other suites: the isolation-level test deliberately commits rows in it from an unpatched `mysql2/promise` session (that session bypasses the patch — useful for tests that need a real outside connection).
- `src/prisma/index.ts` loads the mysql2 entry via `require('../mysql2/index')` (extension-less on purpose: resolves to the `.ts` under ts-jest and to the built `.js` when published). Published `prisma/index.d.ts` must stay self-contained — contract types are structural mirrors of `@prisma/driver-adapter-utils`, which is not a dependency.

## Conventions and gotchas

- ESLint 10 flat config lives in `eslint.config.mjs`; there is no `.eslintrc.js`. `eslint-plugin-no-unsafe-regex` is unmaintained and wrapped in a `Proxy` shim there — keep the shim.
- House style uses `err ? reject(err) : resolve()` expression statements (`@typescript-eslint/no-unused-expressions` is off on purpose).
- `tsconfig.json` sets `ignoreDeprecations: "6.0"`: `moduleResolution` is still node10 and dies in TypeScript 7. When upgrading to TS 7, switch to `Node16` and re-check mysql2/kysely typings (their `.d.ts` entry points resolve differently).
- TypeScript ceiling is 6.0.x: ts-jest peers `<7`, typescript-eslint peers `<6.1.0`.
- ORM/client deps (knex, kysely, typeorm, sequelize, mikro-orm, mysql, mysql2) stay on their current majors; only tooling gets major bumps.
- In tests, `require()` is used deliberately (import order matters for driver patching); keep the `@typescript-eslint/no-require-imports` disable comments.
