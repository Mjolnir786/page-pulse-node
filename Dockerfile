FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src

# Runs as a non-root user (node:node exists in the official image)
USER node

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=3s CMD node -e "require('http').get('http://localhost:8000/healthz', r => process.exit(r.statusCode===200?0:1)).on('error', () => process.exit(1))"

CMD ["node", "src/server.js"]
