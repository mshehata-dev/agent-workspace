FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_HOME=/usr/local/share/corepack \
    PNPM_HOME=/usr/local/share/pnpm \
    PATH=/usr/local/share/pnpm:$PATH

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    git \
    procps \
    python3 \
    ripgrep \
    unzip \
  && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /usr/local/share/corepack /usr/local/share/pnpm /workspace /home/node /tmp/prebake \
  && chown -R node:node /usr/local/share/corepack /usr/local/share/pnpm /workspace /home/node /tmp/prebake

RUN corepack enable && corepack prepare pnpm@10.34.9 --activate

# Preinstall coding agent CLIs (never bake API keys into the image)
RUN npm install -g --no-audit --no-fund \
    @anthropic-ai/claude-code@2.1.319 \
    opencode-ai@1.19.5 \
  && npm cache clean --force

USER node

# Pre-bake @ai-sdk/harness bridge dependencies & .bootstrap-<hash>.ok markers
# for both claude-code and opencode so new sandboxes skip cold `pnpm install`.
COPY --chown=node:node docker/sandbox/prebake-harnesses.mjs /tmp/prebake/prebake-harnesses.mjs
RUN cd /tmp/prebake \
  && npm init -y >/dev/null \
  && npm install --no-audit --no-fund \
       ai@7.0.181 \
       zod@4.6.7 \
       @ai-sdk/harness@1.0.193 \
       @ai-sdk/harness-claude-code@1.0.197 \
       @ai-sdk/harness-opencode@1.0.196 \
  && node /tmp/prebake/prebake-harnesses.mjs \
  && rm -rf /tmp/prebake /home/node/.npm /home/node/.cache

WORKDIR /workspace

CMD ["tail", "-f", "/dev/null"]
