# Agent Gate gateway (PR-17). Build from the repository root:
#   docker build -f apps/gateway/Dockerfile -t agent-gate-gateway .
# Runs the TypeScript sources directly with Node's type stripping (no build step).
FROM node:26.14-bookworm-slim AS deps
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY apps/gateway/package.json apps/gateway/
# Optional build secret "ca": extra CA certificates for networks behind a TLS proxy.
RUN --mount=type=secret,id=ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/ca pnpm install --frozen-lockfile --prod --filter gateway... --ignore-scripts

FROM node:26.14-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
WORKDIR /app
COPY --from=deps /app ./
COPY tsconfig.base.json ./
COPY packages/core/src packages/core/src
COPY apps/gateway/src apps/gateway/src
# Tests and test helpers stay out of the image.
RUN find packages apps -name '*.test.ts' -delete
USER node
EXPOSE 8787
CMD ["node", "apps/gateway/src/index.ts"]
