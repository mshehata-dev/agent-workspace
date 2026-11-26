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

RUN mkdir -p /usr/local/share/corepack /usr/local/share/pnpm /workspace /home/node \
  && chown -R node:node /usr/local/share/corepack /usr/local/share/pnpm /workspace /home/node

RUN corepack enable && corepack prepare pnpm@10.34.9 --activate

# Preinstall the coding agent CLIs (never bake API keys into the image)
RUN npm install -g --no-audit --no-fund \
    @anthropic-ai/claude-code@2.1.319 \
    opencode-ai@1.19.5 \
  && npm cache clean --force

USER node

WORKDIR /workspace

CMD ["tail", "-f", "/dev/null"]
