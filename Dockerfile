# Telly: the UI plus a small Caddy that proxies to JioTV Go.
FROM caddy:2-alpine

LABEL org.opencontainers.image.title="Telly" \
      org.opencontainers.image.description="A TV-style web front end for JioTV Go"

COPY Caddyfile /etc/caddy/Caddyfile
COPY docker-entrypoint.sh /usr/local/bin/telly-entrypoint
COPY ui /srv/telly

ENV PORT=8080
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q --spider "http://127.0.0.1:${PORT}/app/manifest.webmanifest" || exit 1

ENTRYPOINT ["telly-entrypoint"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
