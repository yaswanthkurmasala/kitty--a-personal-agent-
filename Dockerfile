FROM node:24-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

ENV PORT=7860
EXPOSE 7860

CMD ["node", "dist/index.js"]
