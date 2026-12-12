FROM node:22-bookworm-slim
WORKDIR /worker
COPY package*.json ./
RUN npm ci --omit=dev
COPY *.js ./
CMD ["node", "index.js"]
