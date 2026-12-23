# AkarPass sync server

A small Node.js service in front of PostgreSQL. It stores accounts (email and a
scrypt password hash) and vaults that were encrypted on the client. It never
receives a master password or a vault key.

## Run your own

Requirements: Node.js 20+, PostgreSQL 14+, and a reverse proxy that terminates TLS.

```bash
cd server
npm install --omit=dev
createdb akarpass
psql -d akarpass -f schema.sql
DATABASE_URL=postgres://user:password@127.0.0.1/akarpass node server.mjs
```

| Variable | Default | Purpose |
|----------|---------|---------|
| `DATABASE_URL` | – | PostgreSQL connection. Unset: the standard `PG*` variables |
| `HOST` / `PORT` | `127.0.0.1` / `3020` | Listen address |
| `ALLOWED_ORIGINS` | Tauri app origins | Comma-separated browser origins allowed by CORS |
| `MAX_DB_MB` | `500` | New vault data is refused past this database size |

The reverse proxy must set `X-Real-IP` to the client address, because rate limits
use it, and must accept request bodies up to 6 MB. `deploy/akarpass-server.service`
is a hardened systemd unit.

Point the apps at your server with `VITE_AKARPASS_API_URL` (desktop) or
`NEXT_PUBLIC_AKARPASS_API_URL` (web) at build time. For the desktop app, also
change `connect-src` in `apps/desktop/src-tauri/tauri.conf.json`.

## Test

`pnpm build`, then `node packages/sync/test/e2e.mjs https://your-server`. The
script creates two temporary accounts and deletes them at the end.
