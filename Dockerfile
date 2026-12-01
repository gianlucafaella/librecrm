# LibreCRM Server per Linux (senza interfaccia grafica): API HTTPS per client e telefoni + console web locale.
# Costruzione: docker compose build   ·   Avvio: docker compose up -d   (vedi docs/DOCKER.md)

# 1) Interfaccia web (Vite). Electron non serve: niente download del binario.
FROM node:22-bookworm AS ui
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.mjs ./
COPY src ./src
RUN npx vite build

# 2) Dipendenze di produzione (better-sqlite3-multiple-ciphers per Node, compilato se manca il binario).
FROM node:22-bookworm AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# 3) Immagine finale: solo core del server, interfaccia compilata e dipendenze.
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    LIBRECRM_DATA_DIR=/data \
    LIBRECRM_KEY_DIR=/secrets \
    LIBRECRM_CONSOLE_HOST=0.0.0.0 \
    LIBRECRM_AUTO_HOSTS=0
COPY --from=deps /app/node_modules ./node_modules
COPY package.json LICENSE NOTICE THIRD-PARTY-LICENSES.txt ./
COPY server ./server
COPY electron/pdf.js electron/reports.js electron/datadir.js ./electron/
COPY --from=ui /app/dist ./dist
RUN mkdir -p /data /secrets && chown node:node /data /secrets
USER node
VOLUME ["/data", "/secrets"]
EXPOSE 8787 8788
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "require('http').get('http://127.0.0.1:8788/',(r)=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
CMD ["node", "server/boot.js"]
