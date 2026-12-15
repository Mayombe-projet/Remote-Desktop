# syntax=docker/dockerfile:1
# Image de production de l'API (NestJS). Contexte de build : racine du dépôt.
#   docker build -f infra/docker/images/api.Dockerfile -t bureau-api .
# Cibles : `runtime` (par défaut, sans outils de développement) et `migrate` (applique les migrations).

ARG NODE_IMAGE=node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

# ── Compilation (dépendances complètes, client Prisma généré) ──
FROM ${NODE_IMAGE} AS build
# OpenSSL : requis par le moteur de migration de Prisma (cible « migrate »).
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/prisma.config.ts apps/api/
COPY apps/api/prisma apps/api/prisma
COPY apps/peer-server/package.json apps/peer-server/
# `postinstall` génère le client Prisma à partir du schéma copié ci-dessus.
RUN npm ci -w @bureau/shared -w @bureau/api --include-workspace-root --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build -w @bureau/shared \
 && npx -w @bureau/api prisma generate \
 && npm run build -w @bureau/api

# ── Migrations : exécutée une fois avant chaque déploiement (service « migrate ») ──
FROM build AS migrate
WORKDIR /repo/apps/api
USER node
CMD ["npx", "prisma", "migrate", "deploy"]

# ── Exécution : dépendances de production uniquement, utilisateur non privilégié ──
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production APP_ENV=production APP_PORT=3000
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/peer-server/package.json apps/peer-server/
# --legacy-peer-deps / --omit=peer : la CLI Prisma et TypeScript, pairs de @prisma/client, ne sont pas
# installés (inutiles à l'exécution ; −330 Mo). --ignore-scripts : `postinstall` (prisma generate)
# exige la CLI ; le client est déjà compilé dans dist/. argon2 utilise ses binaires précompilés.
RUN npm ci -w @bureau/shared -w @bureau/api --omit=dev --omit=peer --legacy-peer-deps --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force
COPY --from=build /repo/packages/shared/dist packages/shared/dist
COPY --from=build /repo/apps/api/dist apps/api/dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.APP_PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/api/dist/main.js"]
