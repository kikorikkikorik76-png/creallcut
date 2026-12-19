FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY backend/package*.json backend/
RUN cd backend && npm ci --omit=dev
COPY backend backend
COPY frontend frontend
ENV DATA_DIR=/data PORT=8787
VOLUME /data
EXPOSE 8787
WORKDIR /app/backend
CMD ["node", "src/server.js"]
