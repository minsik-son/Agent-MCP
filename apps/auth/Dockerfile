# Agent Gate auth (PR-17). Build from the repository root:
#   docker build -f apps/auth/Dockerfile -t agent-gate-auth .
# Runs the TypeScript sources directly with Node's type stripping (no build step).
FROM node:22.23-bookworm-slim AS deps
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY apps/auth/package.json apps/auth/
# Optional build secret "ca": extra CA certificates for networks behind a TLS proxy.
RUN --mount=type=secret,id=ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/ca pnpm install --frozen-lockfile --prod --filter auth... --ignore-scripts

FROM node:22.23-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8788
WORKDIR /app
COPY --from=deps /app ./
COPY tsconfig.base.json ./
COPY packages/core/src packages/core/src
COPY apps/auth/src apps/auth/src
# Tests and test helpers stay out of the image.
RUN find packages apps -name '*.test.ts' -delete
USER node
EXPOSE 8788
CMD ["node", "apps/auth/src/index.ts"]
