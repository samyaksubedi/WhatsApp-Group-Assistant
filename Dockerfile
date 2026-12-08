# syntax=docker/dockerfile:1
# One image for the api, bot and worker; each compose file picks the command. Node 24 runs the
# TypeScript directly, so there is no build step. Built from the repo root.
FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/bot/package.json apps/bot/
COPY apps/worker/package.json apps/worker/
COPY apps/admin/package.json apps/admin/
RUN pnpm install --frozen-lockfile --prod --filter "@wa/api..." --filter "@wa/bot..." --filter "@wa/worker..."
COPY packages packages
COPY apps/api apps/api
COPY apps/bot apps/bot
COPY apps/worker apps/worker
ENV NODE_ENV=production

# The worker also needs ffmpeg, for videos.
FROM base AS worker
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
USER node
CMD ["node", "apps/worker/src/index.ts"]

FROM base AS bot
USER node
CMD ["node", "apps/bot/src/index.ts"]

FROM base AS api
USER node
ENV PORT=4000
EXPOSE 4000
HEALTHCHECK --interval=20s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "apps/api/src/index.ts"]
