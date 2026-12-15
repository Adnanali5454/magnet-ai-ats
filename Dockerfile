# Magnet production image: web and worker share it (the command decides). Node 22, Nitro node-server output.
#   docker build -t magnet-web .
#   docker run --env-file .env -p 127.0.0.1:4100:4100 magnet-web web
#   docker run --env-file .env magnet-web worker
# The runtime keeps production node_modules plus tsx so the worker (src/worker.ts) and migrations (scripts/setup.ts) run in the image.

FROM node:22-bookworm-slim AS build
WORKDIR /app
# Slow or flaky networks: retry registry fetches instead of failing the whole build (ECONNRESET seen on a home connection).
ENV NPM_CONFIG_FETCH_RETRIES=6 NPM_CONFIG_FETCH_RETRY_MINTIMEOUT=15000 NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=120000 NPM_CONFIG_MAXSOCKETS=6
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN NODE_ENV=production NODE_OPTIONS=--max-old-space-size=4096 npx vite build

FROM node:22-bookworm-slim AS deps
WORKDIR /app
ENV NPM_CONFIG_FETCH_RETRIES=6 NPM_CONFIG_FETCH_RETRY_MINTIMEOUT=15000 NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=120000 NPM_CONFIG_MAXSOCKETS=6
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=4100 NODE_OPTIONS=--enable-source-maps
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.output ./.output
COPY --chown=node:node package.json tsconfig.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node drizzle ./drizzle
# src/server/intake/security.ts imports this file from outside src (shared with magnet-ml); tsx (setup, worker) needs it at run time
COPY --chown=node:node ml/app/injection_patterns.json ./ml/app/injection_patterns.json
COPY --chown=node:node deploy/entrypoint.sh /usr/local/bin/magnet-entrypoint
RUN chmod 0755 /usr/local/bin/magnet-entrypoint && mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4100)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["magnet-entrypoint"]
CMD ["web"]
