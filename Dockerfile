# syntax=docker/dockerfile:1

# ---- dependencies (production only) ----
FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# ---- runtime ----
FROM node:26-alpine AS runtime
ENV NODE_ENV=production \
    PORT=5000
WORKDIR /app

# tini: proper PID 1 so SIGTERM reaches node and graceful shutdown runs
RUN apk add --no-cache tini

COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node scripts/seed.js scripts/sync-indexes.js ./scripts/
COPY --chown=node:node docs/openapi.yaml ./docs/openapi.yaml

USER node
EXPOSE 5000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health/live" > /dev/null || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/server.js"]
