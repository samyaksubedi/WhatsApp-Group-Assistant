# Working on this project

## Before every push

1. Run `pnpm check` (needs `pnpm db:up`). Don't push if it fails.
2. **Update the docs in the same commit as the code:**

   | If you changed | Update |
   |---|---|
   | Anything a user or admin would notice | `CHANGELOG.md`, always |
   | Local setup, scripts, bot commands, folders | `README.md` |
   | Bot commands | also `HELP_TEXT` in `packages/core/src/commands.ts` |
   | Environment variables | `.env.example`, and `docs/deploy.md` if the server needs them |
   | Docker, Coolify, Vercel | `docs/deploy.md` |
   | A design decision | the "Changes" list at the top of `PLAN.md` |

3. Never commit `.env`, keys, or real chat data. Tests and examples use made-up names and numbers.

## Good to know

- Node 24 runs TypeScript directly: imports end in `.ts`, and no enums or other syntax that needs compiling.
- Changed `packages/db/src/schema.ts`? Run `pnpm db:generate` and commit the migration. The API applies it when it starts.
- Only one bot may run per number. Don't test against the live database (`wa`): it sends real WhatsApp messages. Tests use `wa_test`.
- Chat text is untrusted. Keep it inside `wrapChat`, and never let it become instructions or HTML.
