# greenfield agent image: every agent in template/agents, no root at runtime. Build context: template/
FROM node:22-bookworm-slim

ARG BUN_VERSION=1.4.4

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git jq less openssh-client procps python3 ripgrep socat unzip \
    && rm -rf /var/lib/apt/lists/*
# gh from GitHub's own apt repo: Debian's copy is from 2023 and fails on current GitHub APIs.
RUN mkdir -p -m 755 /etc/apt/keyrings \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
       > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*
RUN npm install -g bun@${BUN_VERSION} && npm cache clean --force
COPY --from=ghcr.io/astral-sh/uv:0.13.8 /uv /uvx /usr/local/bin/

ARG GF_UID=10001
ARG GF_GID=10001
RUN set -eu; \
    existing_user="$(getent passwd "$GF_UID" | cut -d: -f1 || true)"; \
    [ -z "$existing_user" ] || userdel -r "$existing_user" 2>/dev/null || userdel "$existing_user"; \
    existing_group="$(getent group "$GF_GID" | cut -d: -f1 || true)"; \
    if [ -n "$existing_group" ]; then \
      useradd -m -u "$GF_UID" -g "$GF_GID" -s /bin/bash agent; \
    else \
      groupadd -g "$GF_GID" agent && useradd -m -u "$GF_UID" -g "$GF_GID" -s /bin/bash agent; \
    fi
COPY sandbox/allow.base /etc/greenfield/allow.base
COPY agents /etc/greenfield/agents
# One file per agent: install it, and add its hosts to the allow-list.
RUN bash -euc 'for f in /etc/greenfield/agents/*; do [[ "${f##*/}" =~ ^[a-z0-9][a-z0-9-]*$ ]] || continue; install=; hosts=; . "$f"; \
      if [ -n "$install" ]; then eval "$install"; fi; \
      for h in $hosts; do echo "$h" >> /etc/greenfield/allow.base; done; done; npm cache clean --force'
# The Docker client, only when the owner ran "greenfield allow docker". The engine is a separate container.
ARG GF_DOCKER=""
RUN if [ -n "$GF_DOCKER" ]; then \
      curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
      && chmod a+r /etc/apt/keyrings/docker.asc \
      && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian bookworm stable" \
         > /etc/apt/sources.list.d/docker.list \
      && apt-get update \
      && apt-get install -y --no-install-recommends docker-ce-cli docker-buildx-plugin docker-compose-plugin \
      && rm -rf /var/lib/apt/lists/*; fi
# System packages the owner allowed with "greenfield allow apt:<package>".
ARG GF_APT=""
RUN if [ -n "$GF_APT" ]; then apt-get update && apt-get install -y --no-install-recommends $GF_APT \
      && rm -rf /var/lib/apt/lists/*; fi
COPY AGENTS.md /etc/greenfield/AGENTS.md
COPY AGENTS.md /etc/claude-code/CLAUDE.md
COPY sandbox/codex-config.toml /etc/greenfield/codex-config.toml
COPY sandbox/docker-config.json /etc/greenfield/docker-config.json
COPY sandbox/proxy.mjs /opt/greenfield/proxy.mjs
COPY --chmod=755 sandbox/gf-enter /usr/local/bin/gf-enter
RUN git config --system safe.directory '*' \
 && git config --system push.default current \
 && git config --system branch.autoSetupMerge false \
 && git config --system gc.auto 0 \
 && git config --system credential.helper '!gh auth git-credential' \
 && git config --system url."https://github.com/".insteadOf "git@github.com:"

# The only way out of the sandbox network is the allow-list proxy (container gf-proxy).
ENV HTTPS_PROXY=http://gf-proxy:8080 HTTP_PROXY=http://gf-proxy:8080 \
    https_proxy=http://gf-proxy:8080 http_proxy=http://gf-proxy:8080 \
    NO_PROXY=localhost,127.0.0.1,::1 no_proxy=localhost,127.0.0.1,::1 \
    NODE_USE_ENV_PROXY=1 NODE_OPTIONS=--disable-warning=UNDICI-EHPA \
    DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 GREENFIELD_SANDBOX=1
USER agent
WORKDIR /home/agent
ENTRYPOINT ["/usr/local/bin/gf-enter"]
