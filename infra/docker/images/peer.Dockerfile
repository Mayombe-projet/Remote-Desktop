# syntax=docker/dockerfile:1
# Image de production du PeerServer. Contexte de build : racine du dépôt.
#   docker build -f infra/docker/images/peer.Dockerfile -t bureau-peer .

ARG NODE_IMAGE=node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

FROM ${NODE_IMAGE} AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/peer-server/package.json apps/peer-server/
RUN npm ci -w @bureau/shared -w @bureau/peer-server --include-workspace-root --ignore-scripts --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/peer-server apps/peer-server
RUN npm run build -w @bureau/shared && npm run build -w @bureau/peer-server

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production PEER_SERVER_PORT=9100
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/peer-server/package.json apps/peer-server/
RUN npm ci -w @bureau/shared -w @bureau/peer-server --omit=dev --omit=peer --legacy-peer-deps --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force
COPY --from=build /repo/packages/shared/dist packages/shared/dist
COPY --from=build /repo/apps/peer-server/dist apps/peer-server/dist
USER node
EXPOSE 9100
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PEER_SERVER_PORT||9100)+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/peer-server/dist/main.js"]
