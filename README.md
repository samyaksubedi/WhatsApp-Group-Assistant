# WhatsApp Group Assistant

A bot that saves a WhatsApp group's messages and sends each person a summary of what they missed, with an admin panel to run it.

- **Summaries on request**, from the last message you read, by DM or as a private web page
- **Explains terms** at each person's level (beginner, intermediate or expert)
- **Daily recap**, at a time and on days the admin picks
- **Understands** voice notes, images, documents and links (videos are off by default)
- **Only me mode**: use your own number and read summaries in the panel, with nothing sent on WhatsApp
- **Admin panel** for summaries, groups, messages, answers, members, costs and settings

## Set it up locally

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/), [Node 24](https://nodejs.org), pnpm (`npm install -g pnpm@10.12.4`), an [OpenAI API key](https://platform.openai.com/api-keys), and a **spare phone number** with WhatsApp. Don't use your own number: WhatsApp can ban numbers used by bots.

```sh
git clone https://github.com/samyaksubedi/WhatsApp-Group-Assistant.git
cd WhatsApp-Group-Assistant
pnpm install
cp .env.example .env        # then put your OPENAI_API_KEY in .env
pnpm db:up                  # starts Postgres, Redis and a test mailbox in Docker
pnpm admin:create --email you@example.com    # asks you to choose a password
pnpm dev                    # starts the bot, worker, API and panel
```

Then:

1. Log in at http://localhost:3100.
2. Scan the QR code with the spare phone: WhatsApp > Linked devices > Link a device.
3. Add the spare number to a small test group, and click **Link** next to it on the Groups page. Only messages sent after this are saved.
4. Send a few messages, then `/summarise 50`.

Good to know:

- After changing the bot, worker or API, stop `pnpm dev` with Ctrl+C and start it again. The panel updates by itself.
- Summary links start with `localhost` locally, so open them on this computer.
- Emails sent locally appear at http://localhost:8035.
- To stop the databases: `pnpm db:down`.

## Commands for group members

| Send in the group | What you get, by DM |
|---|---|
| Reply to a message with `@Bot explain` | Everything after that message |
| `@Bot explain` | The last 24 hours |
| `/summarise 50` or `/summarise 8h` | The last 50 messages, or 8 hours |
| `/explain ROI` or `@Bot what is ROI?` | What a term means |
| `/level beginner` | Answers at that level (or `intermediate`, `expert`) |
| `/short`, `/normal`, `/detailed` | Shorter or longer summaries |
| `/name Asha` | Changes what the bot calls you |
| `/subscribe`, `/stop` | Join or leave the daily recap |
| `/help`, `/about` | All commands, and what's stored |

The `/` commands also work in a DM to the bot.

## Turn on the daily recap

It's off by default. In the panel, open a group and find **Daily recap**. Set the time (9 PM Kathmandu time unless changed), the days, how many hours it covers, and whether it goes to subscribers by DM or to the group.

It covers the hours before its set time, so a 3 AM recap covering 27 hours gets all of the day before. It's skipped when fewer than 10 messages were sent (change this with **Skip if fewer messages than**), and covers at most **Most messages per summary**.

## Use it just for yourself

1. In the panel, open **Settings** and turn on **Only me**. Do this before linking your number, or the bot will answer people as you.
2. Already linked another number? Click **Remove WhatsApp account**.
3. Scan the QR code on Overview with your own phone, then link the groups you want on the Groups page.
4. Use the **Summarise** screen. Daily recaps appear in **Answers**.

In this mode commands do nothing on WhatsApp, and private chats aren't saved. WhatsApp can still ban numbers linked to unofficial apps. **Delete all data** in Settings clears everything except admin logins and the linked account.

## Working on the code

| Command | What it does |
|---|---|
| `pnpm check` | Type-check, test and build. Run it before every push; needs `pnpm db:up`. |
| `pnpm test` | Tests only |
| `pnpm db:generate` | Makes a migration after changing `packages/db/src/schema.ts` |
| `pnpm admin:reset --email you@example.com` | Sets a new panel password |

| Folder | What's in it |
|---|---|
| `apps/bot` | WhatsApp connection: saves messages, reads commands, sends DMs |
| `apps/worker` | AI work: summaries, media, links, recaps |
| `apps/api` | API for the panel; applies database migrations |
| `apps/admin` | The panel and public summary pages (Next.js) |
| `packages/core`, `packages/db` | Shared logic, and the database |
| `infra` | Docker Compose files |

Node runs the TypeScript directly, so only the panel has a build step.

## More

- [CHANGELOG.md](CHANGELOG.md): what changed
- [docs/deploy.md](docs/deploy.md): putting it on a server
- [PLAN.md](PLAN.md): the design and the reasons behind it

**Update the docs in the same push as the code.** [CLAUDE.md](CLAUDE.md) lists which file covers what.
