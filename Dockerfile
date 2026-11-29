# ── Stage 1: build the Vite frontend ────────────────────────────────────────
FROM node:22-alpine AS ui-build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# ── Stage 2: production image ────────────────────────────────────────────────
FROM node:22-alpine
WORKDIR /app

# su-exec: the entrypoint starts as root only to fix the data folder's owner, then
# hands the process to the unprivileged `node` user (see scripts/docker-entrypoint.sh).
RUN apk add --no-cache su-exec

# Install server deps (tsx is a devDep but required to run TypeScript directly)
COPY server/package*.json ./server/
RUN cd server && npm ci

# Copy server source and config
COPY server/src ./server/src
COPY server/tsconfig.json ./server/

# Copy the compiled frontend from stage 1
COPY --from=ui-build /app/dist ./dist

# Data folder (database + saved keys). Owned by `node`; Compose mounts a volume here,
# a host with a disk elsewhere (e.g. /var/data) overrides SAMS_DATA_DIR. The code in
# /app stays owned by root, so the server cannot rewrite itself.
RUN mkdir -p /data && chown node:node /data
COPY scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint-sams.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint-sams.sh

ENV NODE_ENV=production
ENV PORT=3000
ENV SAMS_DATA_DIR=/data
EXPOSE 3000

WORKDIR /app/server
ENTRYPOINT ["docker-entrypoint-sams.sh"]
CMD ["npm", "run", "start"]
