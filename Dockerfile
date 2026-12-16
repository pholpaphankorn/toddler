# toddler on Linux: Node 26, Bubblewrap, forge and agent CLIs at pinned versions.
# No secret belongs in this file, a build argument or an image layer; see docs/docker.md.
FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f

ARG GH_VERSION=2.74.0
ARG GLAB_VERSION=1.60.0
ARG CLAUDE_VERSION=2.1.347
ARG CODEX_VERSION=0.177.4
ARG TARGETARCH

RUN apt-get update \
 && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl git lsof openssh-client procps \
 && curl -fsSL "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${TARGETARCH}.tar.gz" \
    | tar -xz --strip-components=2 -C /usr/local/bin "gh_${GH_VERSION}_linux_${TARGETARCH}/bin/gh" \
 && curl -fsSL "https://gitlab.com/gitlab-org/cli/-/releases/v${GLAB_VERSION}/downloads/glab_${GLAB_VERSION}_linux_${TARGETARCH}.tar.gz" \
    | tar -xz --strip-components=1 -C /usr/local/bin bin/glab \
 && npm install -g "@anthropic-ai/claude-code@${CLAUDE_VERSION}" "@openai/codex@${CODEX_VERSION}" \
 && npm cache clean --force \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/toddler
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY prompts ./prompts
COPY vendor ./vendor
COPY skills ./skills
COPY scripts ./scripts
RUN chmod +x src/main.ts && ln -s /opt/toddler/src/main.ts /usr/local/bin/toddler

# Non-root user; TODDLER_HOME exists and is owned by it so a mounted volume inherits that.
# Home and state are world writable so `docker run --user "$(id -u):$(id -g)"` works with a
# host checkout owned by any uid; git trusts the mounted checkout whatever its owner.
RUN useradd --create-home --uid 10001 toddler \
 && mkdir -p /home/toddler/.toddler /work \
 && chown -R toddler:toddler /home/toddler /work \
 && chmod 0777 /home/toddler /home/toddler/.toddler \
 && git config --system --add safe.directory /work
USER toddler
ENV HOME=/home/toddler \
    TODDLER_LOGIN=server \
    TODDLER_HOME=/home/toddler/.toddler
VOLUME /home/toddler/.toddler
WORKDIR /work
ENTRYPOINT ["toddler"]
CMD ["doctor"]
