# Autonomous developer sandbox image. Build context is assembled by scripts/agent/build-image.mjs from a clean
# `git archive` of origin/main (no git history, no environment files): ./app (the repo tree) and ./agent (this folder).
# No secrets are baked in. The container runs non-root, read-only, with all capabilities dropped (see scripts/agent/lib/dockerArgs.mjs).
# Follow-up: pin the base image by digest once the owner picks one (docs/agent/README.md).
FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ripgrep tar ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Pinned model CLI (installed with its install script so the native binary is present).
RUN npm install -g @anthropic-ai/claude-code@2.1.318 && npm cache clean --force

RUN groupadd -g 10001 agent && useradd -u 10001 -g 10001 -m -d /home/agent -s /usr/sbin/nologin agent

# Dependencies from the lockfile, scripts disabled (no install-time code execution from third-party packages).
WORKDIR /opt/deps
COPY app/package.json app/package-lock.json ./
RUN npm ci --ignore-scripts && chown -R root:root /opt/deps && chmod -R a+rX,go-w /opt/deps

# Caches that vite/vitest want inside node_modules point at tmpfs, so the dependency tree itself stays read-only for everyone.
RUN ln -s /tmp/nm-cache /opt/deps/node_modules/.vite && ln -s /tmp/nm-cache /opt/deps/node_modules/.vitest && ln -s /tmp/nm-cache /opt/deps/node_modules/.vite-temp

COPY agent/ /opt/agent/
RUN chown -R root:root /opt/agent && chmod -R a+rX,go-w /opt/agent

ARG LOCKFILE_SHA=unknown
LABEL org.opencontainers.image.title="care-hub-agent" care-hub.lockfile-sha="${LOCKFILE_SHA}"

USER 10001:10001
WORKDIR /work
ENTRYPOINT ["node", "/opt/agent/main.mjs"]
