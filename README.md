# whatsapp-baileys

WhatsApp bot & HTTP API built on [Baileys](https://github.com/WhiskeySockets/Baileys) (multi-device WebSocket client, no browser/Puppeteer) and [Hono](https://hono.dev). One process runs both: an HTTP API for sending messages/media/etc. programmatically, and a persistent WhatsApp socket for receiving messages and running bot behavior (auto-reply, forwarding, `!`-commands, call handling).

## Requirements

- [Bun](https://bun.sh) (runtime — not Node.js)
- For local (non-Docker) sticker conversion: no extra system deps, `ffmpeg-static` bundles its own binary

## Getting started

```sh
bun install
cp .env.example .env   # then edit values, see below
bun run dev
```

Devices (one per WhatsApp number) and their logins live in core-hub, so core-hub must be running and `CORE_HUB_URL` / `CORE_HUB_TOKEN` must be set. A device that is not linked yet prints its QR code here; it is also served by `GET /api/v1/devices/{deviceId}/connection`. A restart needs no new scan.

The HTTP API listens on `PORT` (default `2881`). All `/api/v1/*` routes are defined with [`@hono/zod-openapi`](https://github.com/honojs/middleware/tree/main/packages/zod-openapi) — request bodies/params are Zod-validated automatically, and the generated OpenAPI 3.0 spec is served at `/openapi.json`.

## Scripts

| Command | Description |
| --- | --- |
| `bun run dev` | Start with hot reload |
| `bun run start` | Start without hot reload |
| `bun run typecheck` | Type-check with `tsc --noEmit` |

## API

All endpoints live under `/api/v1/devices/{deviceId}` (messages, media, social, chat, groups, broadcast, privacy, calls, status) plus a health check at `/status`. Full request/response schemas are self-documenting via the generated spec:

```
GET /openapi.json
```

Load that URL into any OpenAPI viewer (e.g. [Swagger Editor](https://editor.swagger.io)) for interactive docs — there's no bundled UI in this repo.

## Configuration

All environment variables are validated with Zod ([src/config/type.config.ts](src/config/type.config.ts)). See [.env.example](.env.example) for the full list with descriptions. Highlights:

- `CORE_HUB_URL` / `CORE_HUB_TOKEN` — required, see [Devices](#devices)
- `WA_AUTO_REPLY_ENABLED` / `WA_AUTO_REPLY_MESSAGE` — static auto-reply for private chats
- `WA_FORWARD_ENABLED` / `WA_FORWARD_SOURCE_WHITELIST` / `WA_FORWARD_TARGET_JIDS` — forward messages from specific chats to other chats
- `WA_REDIRECT_GROUP_ID` — forward every private message into this group, with reply-routing back to the original sender
- `WA_COMMAND_ADMIN_JIDS` — whitelist of JIDs allowed to run `!`-commands (empty disables all commands)
- `WA_REJECT_CALLS` — auto-reject incoming voice/video calls with a text reply; call outcomes are reported to `WA_REDIRECT_GROUP_ID` when set

## Devices

One process runs many numbers. This service stores nothing itself: core-hub owns the device list and keeps every login (creds and signal keys, encrypted) and is reached over its internal API (`/api/internal/whatsapp`).

- **List** — every 30 seconds, and at once on `POST /api/v1/devices/sync`, the enabled devices of core-hub are started and the others stopped.
- **Lease** — a process leases a device for 60 seconds and renews it. core-hub refuses writes from anyone else, so two processes never use one login. On SIGTERM leases are released and another process can take over.
- **core-hub down** — numbers stay connected. When a login write fails through every retry the device reconnects with the last saved login until core-hub is back.
- **In memory only** — sockets, QR codes, and the message, group and reply-mapping caches; a restart loses these.

The bot settings below (auto-reply, forwarding, redirect, commands, calls) come from `.env` and apply to **every** device.

## Architecture

See [CLAUDE.md](CLAUDE.md) for a detailed breakdown of the layers (controllers → services → Baileys), the event pipeline, JID/LID handling, and the command/call/redirect subsystems.

## Security note

There is currently **no authentication** on the HTTP API and no SSRF/size guard on media URL uploads — don't expose the port beyond a trusted network as-is.

## Deployment

Deploy hanya lewat GitHub Release, sama seperti core-hub. Push dan pull request hanya menjalankan typecheck dan test.

| Release | Tag | Tag dibuat dari | Tujuan |
| --- | --- | --- | --- |
| Pre-release | `v1.2.0-rc.1` | `develop` | environment `stage` |
| Release | `v1.2.0` | `main` | environment `production` |

```sh
make release-stage VERSION=v0.1.0-rc.1
make release-prod VERSION=v0.1.0
```

Tiap environment di GitHub (Settings → Environments) butuh variable `DEPLOY_PATH`, serta secret `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`.

Di server, tiap environment punya folder sendiri berisi `.env` (salin dari [.env.example](.env.example)). Tulis `DEPLOY_ENV` tanpa komentar di baris yang sama (`stage` atau `production`). Yang wajib berbeda dari contoh:

```env
NODE_ENV=production
LOG_LEVEL=info
DEPLOY_ENV=stage
PORT=2882                           # stage dan production di satu server harus beda port
BIND_ADDR=172.17.0.1
CORE_HUB_URL=http://host.docker.internal:<SERVER_PORT core-hub>
CORE_HUB_TOKEN=                     # sama dengan WHATSAPP_INTERNAL_TOKEN di core-hub
```

Lalu di `.env` core-hub environment yang sama: `WHATSAPP_URL=http://host.docker.internal:<PORT bot>`.

Jangan arahkan stage dan production ke core-hub yang sama, dan jangan login-kan nomor production di stage.

## Docker

```sh
docker compose up -d --build
```

See [docker-compose.yml](docker-compose.yml). No volume is needed: logins are kept by core-hub.
