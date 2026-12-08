# Deploying

The backend runs on Coolify, the panel on Vercel. Push to `main` and both redeploy. The reasons behind this setup are in PLAN.md, section 18.

## Coolify (project "WhatsApp Assistant", environment production)

1. Push this folder to a **private** GitHub repo and give Coolify's GitHub App access.
2. DNS: an `A` record `api-wa` to the VPS IP (Cloudflare: DNS only).
3. Create **PostgreSQL 17** `wa-db` and **Redis** `wa-redis`, both private. Redis custom config:
   ```
   appendonly yes
   maxmemory-policy noeviction
   ```
4. Shared Variables of the environment, referenced from each resource as `{{environment.NAME}}`:

   | Name | Value | Used by |
   |---|---|---|
   | `DATABASE_URL` | internal URL of `wa-db` | all |
   | `REDIS_URL` | internal URL of `wa-redis` | all |
   | `APP_URL` | `https://wa.samyaklabs.com` | all |
   | `OPENAI_API_KEY` | from OpenAI, with a hard monthly limit | worker |
   | `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | Gmail address, app password, the same address | api, bot |

5. Three resources from the repo: build pack **Docker Compose**, base directory `/`, Advanced > **Connect to predefined network**.

   | Resource | Compose file | Domain | Watch paths |
   |---|---|---|---|
   | `wa-api` | `/infra/docker-compose.api.yml` | `https://api-wa.samyaklabs.com:4000` | `apps/api/**`, `packages/**`, `Dockerfile`, `pnpm-lock.yaml`, `infra/docker-compose.api.yml` |
   | `wa-worker` | `/infra/docker-compose.worker.yml` | none | `apps/worker/**`, `packages/**`, `Dockerfile`, `pnpm-lock.yaml`, `infra/docker-compose.worker.yml` |
   | `wa-bot` | `/infra/docker-compose.bot.yml` | none | `apps/bot/**`, `packages/**`, `Dockerfile`, `pnpm-lock.yaml`, `infra/docker-compose.bot.yml` |

   If Coolify adds a `www.` copy of the domain, remove it. Never scale or clone `wa-bot`.
6. Check `https://api-wa.samyaklabs.com/v1/health/ready`: both must say `ok`.
7. `wa-api` > Terminal: `node apps/api/src/cli/create-admin.ts --email you@example.com`
8. `wa-db` > Backups: daily to a private bucket off the VPS, keep at least 14. Restore one into a scratch database before relying on it. The backup includes the WhatsApp session, so treat it like a password.

## Vercel (the panel)

Import the repo: framework Next.js, root directory `apps/admin`, Node 24. Environment variable `NEXT_PUBLIC_API_URL=https://api-wa.samyaklabs.com`. Add the domain `wa.samyaklabs.com` and the DNS record Vercel shows. Preview URLs can't log in.

## First run

1. Log in at `https://wa.samyaklabs.com` and scan the QR code with the **spare SIM's** phone.
2. Add that number to the group, then approve the group on the Groups page.

## Before moving from local to the server

Local and production have separate databases, so the server asks for its own QR scan. **Stop the local bot first**, then remove the old device on the phone under Linked devices.

## If something breaks

| Problem | What to do |
|---|---|
| 405 in the bot's log | WhatsApp refuses an old web version. Restart `wa-bot` (it fetches the live one); if that fails, update `baileys`. |
| 403, or "Refused by WhatsApp" | The number is restricted or banned. Check the phone. Don't keep reconnecting. |
| Linking works at home but never on the VPS | The only sign of an IP block. Set `WA_PROXY_URL` on `wa-bot`. |
| Forgot the panel password and email is down | `wa-api` > Terminal: `node apps/api/src/cli/reset-admin-password.ts --email you@example.com` |
