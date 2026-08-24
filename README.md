# EventScale Intelligence Platform

Production-ready EventScale — a cost & event intelligence platform built on
Next.js (App Router), ClickHouse, and Redis/BullMQ. This repository ships the
full application source plus a single-file installer that brings up the entire
stack (ClickHouse, Redis, app, and ingest worker) on a fresh machine.

## What's here

```
src/                  Next.js application source (App Router, TS, Tailwind, shadcn/ui)
.github/workflows/    CI: lint, typecheck, build, audit + e2e smoke
scripts/              clickhouse-init.sql, smoke-test.mjs, init-clickhouse.mjs
install.py            Single-file installer (embeds app source + schema + seed data)
scripts/sync-installer.py  Regenerates install.py's embedded sources from src/
```

## Quick start (app only)

```bash
cp .env.example .env.local   # fill in secrets
npm ci
npm run dev                  # http://localhost:3000
```

Requires a reachable ClickHouse and Redis (see `eventscale/docker-compose.yml`,
or use the installer below which creates both).

## Quick start (full stack, one command)

```bash
python3 install.py           # infra + schema + app + dev server
python3 install.py --no-dev  # install but don't start the server
python3 install.py --verify  # self-check embedded sources and prerequisites
```

The installer starts ClickHouse and Redis as Docker containers, applies the
ClickHouse schema and seed data, then scaffolds and runs the app.

## Environment

Copy `.env.example` to `.env.local` and set:

- `NEXTAUTH_SECRET` — JWT signing secret (`openssl rand -base64 32`)
- `NEXTAUTH_URL` — public origin of the app
- `CLICKHOUSE_URL` / `CLICKHOUSE_USER` / `CLICKHOUSE_PASSWORD`
- `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` / `REDIS_TLS`
- `ENCRYPTION_KEY` — at-rest encryption for provider credentials
- `ALLOW_DEMO_ACCOUNTS` / `NEXT_PUBLIC_DEMO_ACCOUNTS` — demo users
- Optional: `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, SMTP, AWS SDK creds

## Production notes

- Set `CLICKHOUSE_PASSWORD` and `REDIS_PASSWORD`; keep both services bound to
  `127.0.0.1` or behind a private network.
- The ingest worker (`npm run worker` at the repo root) drains the BullMQ queue into
  ClickHouse and can be scaled independently of the web server.
- `ALLOW_DEMO_ACCOUNTS` is off by default in production.

## CI

`.github/workflows/ci.yml` runs lint, typecheck, build, and `npm audit` on every
push, plus an e2e smoke test that boots ClickHouse + Redis as service containers,
initializes the schema, starts the app, and runs `scripts/smoke-test.mjs`.
