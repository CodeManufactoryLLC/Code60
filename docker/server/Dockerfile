# Build this preview's UI and gateway together. The release supplies the matching
# Linux native helpers, offline models, runtime dependencies and non-root launcher.
FROM node:24.22.0-bookworm-slim@sha256:a8efdaa8f2458a83ad61c9b8e957c94c2312a9e60604d5b9b093cf89ad9f5984 AS build
WORKDIR /source
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig*.json vite.config.ts ./
COPY src ./src
RUN npm pkg set version="$(node -p 'require("./package.json").version')-portable.1" && node node_modules/typescript/bin/tsc -p tsconfig.build.json && node node_modules/vite/bin/vite.js build

FROM mjholliday/code60:1.0.0-alpha.28@sha256:da007ea7aea0d0a42913888862d3760a8f95e8a9a35547f6f31426fcefb3a6c6
USER root
RUN rm -rf /opt/code60/dist/renderer
COPY --from=build /source/dist/ /opt/code60/dist/
COPY --from=build /source/package.json /opt/code60/package.json
RUN install -d -o node -g node -m 700 /control
COPY docker/server/*.mjs /opt/code60/
COPY --chmod=755 docker/server/launch /opt/code60/launch
USER node
ENTRYPOINT ["/usr/bin/tini","--","/opt/code60/launch"]
CMD ["serve"]
