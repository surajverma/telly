# Telly: the UI plus a small nginx that proxies everything else to JioTV Go.
FROM nginx:alpine-slim

LABEL org.opencontainers.image.title="Telly" \
      org.opencontainers.image.description="A TV-style web front end for JioTV Go"

COPY docker/nginx.conf.template /etc/nginx/telly.conf.template
COPY docker/telly-proxy.conf /etc/nginx/telly-proxy.conf
COPY docker-entrypoint.sh /usr/local/bin/telly-entrypoint
COPY ui /srv/telly

# Stamp the build (commit and date) into the app, shown in Settings.
ARG TELLY_BUILD=dev
RUN sed -i "s/BUILD = \"dev\"/BUILD = \"${TELLY_BUILD}\"/" /srv/telly/app/js/version.js

ENV PORT=8080 \
    TELLY_NGINX_CONF=/tmp/nginx.conf
EXPOSE 8080

# No root needed: the port is above 1024 and everything nginx writes is in /tmp.
USER nginx

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q --spider "http://127.0.0.1:${PORT}/app/manifest.webmanifest" || exit 1

ENTRYPOINT ["telly-entrypoint"]
