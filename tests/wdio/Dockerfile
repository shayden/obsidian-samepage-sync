# Isolated Obsidian E2E runner: Electron under Xvfb, driven by wdio.
# Build context is the repo root (see compose.yaml); Dockerfile.dockerignore
# keeps the context down to the plugin build and tests/wdio.
FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
        xvfb xauth herbstluftwm ca-certificates \
        libnss3 libgtk-3-0 libgbm1 libasound2 libxss1 libxshmfence1 libdrm2 \
        libx11-xcb1 libxcomposite1 libxdamage1 libxrandr2 libatk-bridge2.0-0 \
        libcups2 libsecret-1-0 libxkbfile1 libnotify4 \
    && rm -rf /var/lib/apt/lists/*

# Non-root: Electron then runs with --no-sandbox (set in wdio.conf.mts).
RUN useradd -m -u 10001 e2e && mkdir -p /e2e /cache && chown e2e:e2e /e2e /cache
USER e2e
WORKDIR /e2e

COPY --chown=e2e:e2e tests/wdio/package.json tests/wdio/package-lock.json ./
RUN npm ci --ignore-scripts

COPY --chown=e2e:e2e tests/wdio/ ./
COPY --chown=e2e:e2e main.js manifest.json styles.css ./plugin/
# Over the samepage profile's 4 MiB raster cap (E4); built here, never committed.
RUN node fixtures/make-png.mjs vaults/basic/Attachments/oversize.png 1280

ENV OBSIDIAN_CACHE=/cache
CMD ["sh", "./run-in-xvfb.sh"]
