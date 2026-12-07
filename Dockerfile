# Price Claim Replay - image produksi (Node.js, tanpa dependensi runtime).
# Tahap 1 membangun TypeScript; tahap 2 hanya membawa hasil build + aset publik.
# Tidak ada rahasia di image: kunci disuntikkan saat runtime dari secret platform.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --no-audit --no-fund
COPY src ./src
RUN npm run build && rm -rf dist/test dist/scripts && find dist -name '*.map' -delete

FROM node:22-slim
ENV NODE_ENV=production \
    PORT=3000 \
    ENABLE_REVIEW_PAGES=false
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node public ./public
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server/main.js"]
