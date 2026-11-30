FROM node:22-alpine
ENV TZ=America/Fortaleza NODE_ENV=production NODE_OPTIONS=--disable-warning=ExperimentalWarning
# ffmpeg: converte o áudio do WhatsApp (OGG/Opus) para MP3 antes da transcrição
RUN apk add --no-cache tzdata ffmpeg
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY scripts ./scripts
VOLUME ["/app/auth", "/app/data"]
CMD ["node", "src/index.js"]
