FROM node:20-bookworm-slim

ENV NODE_ENV=production \
    PORT=3001 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    CHROME_PATH=/usr/bin/chromium \
    CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium \
    NODE_OPTIONS=--max-old-space-size=160 \
    MAX_CONCURRENT_CONTAINERS=1 \
    CONTAINER_IDLE_TIMEOUT_MS=90000 \
    CHROME_JS_MAX_OLD_SPACE_MB=192 \
    SCREENCAST_QUALITY=72 \
    SCREENCAST_EVERY_NTH=2 \
    MEMORY_WARN_MB=380

# Install Chromium and required Linux runtime libraries + fonts for headless CDP rendering
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    chromium \
    fonts-liberation \
    fonts-noto-color-emoji \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libx11-xcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    tini \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src

# Default persistent data directory (mount a Render Persistent Disk at /data)
RUN mkdir -p /data/containers

EXPOSE 3001

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/server.js"]
