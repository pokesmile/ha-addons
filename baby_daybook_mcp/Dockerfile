# Builds the upstream OAuth MCP server at a pinned, reviewed commit.
FROM node:24.14.0-bookworm-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ARG SDK_COMMIT=ffcce56fbb6da62116c35c89e23efb9febe1b86d
WORKDIR /src
RUN git clone https://github.com/kamilio/baby-daybook-sdk.git . && git checkout "${SDK_COMMIT}"
COPY allowlist.patch /tmp/allowlist.patch
RUN git apply /tmp/allowlist.patch && npm ci && npm run build

FROM node:24.14.0-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends nginx-light jq openssl \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /src/dist/oauth-server.js /src/dist/oauth-server.js.map /app/dist/
COPY --from=build /src/data/pdf-fonts /app/data/pdf-fonts
COPY nginx.conf.template /etc/nginx/baby-daybook.conf.template
COPY run.sh /run.sh
RUN chmod 755 /run.sh
CMD ["/run.sh"]
