# nowdothis-push

Cloudflare Worker + Durable Object that schedules and sends Web Push notifications for `now do this`.

Everything deployable is described in `wrangler.jsonc`:

- `name`: `nowdothis-push`
- `main`: `src/index.js`
- `workers_dev`: `true`
- `vars`: public VAPID key + VAPID subject
- `durable_objects.bindings`: `ALARMS` → `AlarmScheduler`
- `migrations`: `AlarmScheduler` as a SQLite-backed Durable Object
- `kv_namespaces`: `FEEDBACK_IMAGES` → KV namespace storing feedback screenshots

The only values not in git are Worker secrets: `VAPID_PRIVATE_JWK` (Web Push) and `GITHUB_TOKEN` (feedback issues). The GitHub token needs **Issues: read/write** on `Hnasar/nowdothis` (a fine-grained PAT is recommended); it is used to create labeled GitHub issues. Feedback screenshots are stored in the `FEEDBACK_IMAGES` KV namespace and served by the Worker at `/feedback/image/<key>`.

The account uses the `hnasarat` workers.dev subdomain, so the deployed endpoint is `https://nowdothis-push.hnasarat.workers.dev`. That account-level subdomain is configured once in Cloudflare; everything else is in `wrangler.jsonc`.

## Deploy

Pushes to `main` deploy the Worker through GitHub Actions after tests pass, provided repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set. The token needs Workers Scripts edit access (and Account Settings read access).

Manual deploy:

```sh
cd worker
npx wrangler@latest login
npx wrangler@latest deploy
```

On a fresh account/worker, set the secrets once:

```sh
npx wrangler@latest secret put VAPID_PRIVATE_JWK
npx wrangler@latest secret put GITHUB_TOKEN
```

`VAPID_PRIVATE_JWK` is the private JWK JSON for the P-256 key whose public point is `vars.VAPID_PUBLIC_KEY` in `wrangler.jsonc` (the same public key is embedded in `index.html`). `GITHUB_TOKEN` needs Issues read/write on the repo for feedback.

## Local development

Copy `.dev.vars.example` to `.dev.vars`, fill in `VAPID_PRIVATE_JWK`, then:

```sh
npx wrangler@latest dev
```

Production allows only `https://hnasar.github.io` (`vars.ALLOWED_ORIGINS` in `wrangler.jsonc`). For local browser testing override `ALLOWED_ORIGINS` in `.dev.vars` (e.g. `http://localhost:8177,http://127.0.0.1:8177`).

## API

- `GET /health` → `{ "ok": true }`
- `POST /schedule` — body: `{ id, fireAt, title, body, subscription }`
  - `id`: 8–80 chars `[A-Za-z0-9_-]`, stable per browser/device
  - `fireAt`: epoch ms, between now and +24h
  - `subscription`: Web Push subscription; endpoint must be a known push service host (FCM, Mozilla, Apple, Windows)
  - Rate limited per IP (30/min) and per device id (20/min); request body capped at 16 KiB
- `POST /cancel` — body: `{ id, rev }`; clears any pending alarm for that device id (stale revisions are ignored)
- `POST /feedback` — multipart form: `category` (`bug`|`feature`), `title`, `body`, `submitterId`, optional `image` files (max 2, 4 MB each, png/jpeg/webp). Creates a public GitHub issue labeled `in-app` + category; screenshots are stored in KV and embedded in the issue via Worker image URLs. Per-IP 20/hour, per-submitter 5/hour.
- `GET /feedback/image/<key>` — serves a stored feedback screenshot (immutable cache).
- `GET /feedback/issues?submitterId=...` — returns prior in-app issues created by that random submitter ID. Per-IP 60/minute.

Device push alarms use namespace `alarm:<id>` Durable Objects and rate limits use separate `rate-*` objects. The latest `rev` wins for schedule/cancel. Cancelled alarms are deleted; failed push sends are retried up to 3 times with backoff. Feedback data (title, body, submitter id marker) is stored in the GitHub issue; feedback images are stored in the `FEEDBACK_IMAGES` KV namespace.
