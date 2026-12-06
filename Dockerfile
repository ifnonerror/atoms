ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
WORKDIR /app
COPY package*.json ./
RUN npm ci
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    libreoffice-impress \
    poppler-utils \
    chromium \
    fonts-noto-cjk \
  && pip3 install --no-cache-dir --break-system-packages python-pptx==1.0.2 \
  && rm -rf /var/lib/apt/lists/*
COPY . .
ARG VITE_PREVIEW_ORIGIN
ENV VITE_PREVIEW_ORIGIN=$VITE_PREVIEW_ORIGIN
RUN npm run build
ENV NODE_ENV=production
EXPOSE 4310 4312
# The non-root runtime creates DATA_DIR even with PostgreSQL/S3 configured.
RUN mkdir -p /app/.data && chown node:node /app/.data
USER node
CMD ["npm", "start"]
