FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server/ ./server/
COPY client/ ./client/
COPY dist/ ./dist/
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173 DATABASE_PATH=/data/dating-disrupted.sqlite ENABLE_TEST_ACCOUNTS=false TRUST_PROXY_HOPS=1
USER node
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD node -e "fetch('http://127.0.0.1:4173/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
