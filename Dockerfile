FROM node:22-slim

WORKDIR /app

# Copier package.json et .npmrc (legacy-peer-deps=true) avant l'installation
COPY package.json .npmrc ./
RUN npm install --legacy-peer-deps --no-audit --no-fund

# Copier le code source et compiler le frontend Vite
COPY . .
RUN npm run build \
  && mkdir -p /app/vault_data/blobs \
  && chmod -R 777 /app/vault_data

ENV NODE_ENV=production

EXPOSE 10000

CMD ["npm", "start"]
