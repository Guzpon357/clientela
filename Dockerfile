FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
COPY sql ./sql
COPY scripts ./scripts
USER node
EXPOSE 3000
# crea/actualiza las tablas y arranca
CMD ["sh", "-c", "node scripts/migrar.js && node src/server.js"]
