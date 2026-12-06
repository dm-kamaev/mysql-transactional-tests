# AGENTS.md

Patches `mysql`/`mysql2` drivers so each test runs in a transaction that rolls back afterwards. Published entry points are the tracked build output `mysql/` and `mysql2/` (built from `src/mysql`, `src/mysql2`).

## Commands (Makefile)

- `make test` — jest (needs a running MySQL, see below)
- `make lint` / `make lint_fix` — eslint over `src/ test/`
- `make check_ts` — `tsc --noEmit`
- `make test_coverage` — jest with coverage
- `make build` — lint + compile `mysql/` and `mysql2/` (run after any `src/` change; output is tracked)
- `make ci` — lint, typecheck, coverage, build (swaps in `test/mysql.config.ci.json`; CI only)

## Test database

Tests need MySQL matching `test/mysql.config.json` (gitignored — never commit it; see `test/mysql.config.example.json`). Defaults: `127.0.0.1:3307`, user `root`, database `Fi_analyze`.

- Root must use `mysql_native_password` — the `mysql` driver cannot do `caching_sha2_password`. Start with `mysql:8.0 --default-authentication-plugin=mysql_native_password`.
- Load `test/migration.sql` — it hardcodes the `Test.` schema prefix, substitute your config's database name if different:

```sh
docker run -d --name mtt-mysql -e MYSQL_ROOT_PASSWORD=<pw> -e MYSQL_DATABASE=<db> -p 3307:3306 mysql:8.0 --default-authentication-plugin=mysql_native_password
sed "s/\bTest\./<db>./g" test/migration.sql | docker exec -i mtt-mysql mysql -uroot -p<pw> <db>
```

## Conventions and gotchas

- ESLint 10 flat config lives in `eslint.config.mjs`; there is no `.eslintrc.js`. `eslint-plugin-no-unsafe-regex` is unmaintained and wrapped in a `Proxy` shim there — keep the shim.
- House style uses `err ? reject(err) : resolve()` expression statements (`@typescript-eslint/no-unused-expressions` is off on purpose).
- `tsconfig.json` sets `ignoreDeprecations: "6.0"`: `moduleResolution` is still node10 and dies in TypeScript 7. When upgrading to TS 7, switch to `Node16` and re-check mysql2/kysely typings (their `.d.ts` entry points resolve differently).
- TypeScript ceiling is 6.0.x: ts-jest peers `<7`, typescript-eslint peers `<6.1.0`.
- ORM/client deps (knex, kysely, typeorm, sequelize, mikro-orm, mysql, mysql2) stay on their current majors; only tooling gets major bumps.
- In tests, `require()` is used deliberately (import order matters for driver patching); keep the `@typescript-eslint/no-require-imports` disable comments.
