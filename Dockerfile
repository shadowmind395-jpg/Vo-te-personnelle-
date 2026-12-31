FROM node:22-slim

WORKDIR /app

# Installer les dépendances (pas de package-lock.json requis)
COPY package.json ./
RUN npm install --no-audit --no-fund

# Copier le code et compiler le frontend Vite
COPY . .
RUN npm run build \
  && mkdir -p /app/vault_data/blobs \
  && chmod -R 777 /app/vault_data

ENV NODE_ENV=production
# Port par défaut compatible Hugging Face Spaces Docker (7860) ;
# Render/Koyeb le surchargent automatiquement via leur variable PORT.
ENV PORT=7860

EXPOSE 7860

CMD ["npm", "start"]
