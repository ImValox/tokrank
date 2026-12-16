FROM node:22-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core fontconfig && fc-cache -f && rm -rf /var/lib/apt/lists/*
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build && npm prune --omit=dev
ENV PORT=4110
ENV TOKRANK_DB_PATH=/data/tokrank.db
VOLUME ["/data"]
EXPOSE 4110
CMD ["node", "dist/server/index.js"]
