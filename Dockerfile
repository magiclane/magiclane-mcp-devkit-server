# The base of both stages: Node.js 22, the version the package and the extension name (22.12 or
# later) and the tests run on, pinned by its exact version and digest, so that every build starts
# from the same files. To move it on, take the digest of the new tag's image index:
#   docker buildx imagetools inspect node:22.<x>.<y>-slim
ARG NODE_IMAGE=node:22.23.5-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

# Build stage: every dependency, to bundle the TypeScript sources into dist/.
# The build context is only what this stage copies (see .dockerignore), so a working
# checkout builds the same image as a clean clone.
FROM ${NODE_IMAGE} AS build

WORKDIR /app

COPY package.json package-lock.json ./

RUN npm ci --ignore-scripts

COPY tsconfig.json rollup.config.js ./
COPY src ./src

# The two server bundles and their source maps, without the type check that `npm run build` adds (build:ts).
RUN npm run build:rollup

# Runtime stage: the bundles, the runtime dependencies and the license, nothing else.
FROM ${NODE_IMAGE}

# The base's name, for the label below (an ARG given before the first FROM must be named again).
ARG NODE_IMAGE

LABEL org.opencontainers.image.title="Magic Lane MCP DevKit Server" \
      org.opencontainers.image.description="MCP server for a Magic Lane developer account: Magic Lane Studio styles, developer portal projects and API keys, and offline maps." \
      org.opencontainers.image.vendor="Magic Lane International B.V." \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.source="https://github.com/magiclane/magiclane-mcp-devkit-server" \
      org.opencontainers.image.documentation="https://github.com/magiclane/magiclane-mcp-devkit-server#docker" \
      org.opencontainers.image.base.name="${NODE_IMAGE}"

ENV NODE_ENV=production

WORKDIR /app

COPY package.json package-lock.json ./

RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY LICENSE ./
COPY LICENSES ./LICENSES
COPY --from=build /app/dist ./dist

# The server needs no root rights. The files above belong to root, so it cannot change them.
USER node

# The stdio server. For the HTTP server: node dist/devkit-server-http.esm.js (docs/http-server-setup.md).
CMD ["node", "--enable-source-maps", "dist/devkit-server.esm.js"]
