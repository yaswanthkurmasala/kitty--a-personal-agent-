FROM node:24-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build && npm prune --omit=dev

ENV PORT=7860
EXPOSE 7860

CMD ["node", "--max-old-space-size=384", "dist/index.js"]
