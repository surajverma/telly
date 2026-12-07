#!/bin/sh
# Builds nginx's config from the environment, checks it, then starts nginx
# (or runs the given command instead).
set -e

PORT="${PORT:-8080}"
TEMPLATE="${TELLY_TEMPLATE:-/etc/nginx/telly.conf.template}"
CONF="${TELLY_NGINX_CONF:-/etc/nginx/nginx.conf}"

if [ -z "${JIOTV_UPSTREAM}" ]; then
	echo "telly: JIOTV_UPSTREAM is not set." >&2
	echo "telly: set it to where JioTV Go runs, e.g. JIOTV_UPSTREAM=http://192.168.1.20:5001" >&2
	exit 1
fi

# Accept "host:port" as well as "http://host:port"; drop a trailing slash.
upstream="${JIOTV_UPSTREAM%/}"
case "$upstream" in
	http://*|https://*) ;;
	*) upstream="http://$upstream" ;;
esac

# Name server for looking JioTV Go up (Docker's, or the system's).
resolver="$(awk '/^nameserver/ { print $2; exit }' /etc/resolv.conf 2>/dev/null)"
case "$resolver" in
	*:*) resolver="[$resolver]" ;; # IPv6 address
	"") resolver="127.0.0.11" ;;
esac

# Trusted proxies: "private_ranges" (default) or space-separated CIDRs.
trusted=""
for cidr in ${TRUSTED_PROXIES:-private_ranges}; do
	if [ "$cidr" = "private_ranges" ]; then
		for r in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8 100.64.0.0/10 ::1/128 fc00::/7 fe80::/10; do
			trusted="${trusted}    ${r} 1;\n"
		done
	else
		trusted="${trusted}    ${cidr} 1;\n"
	fi
done

# Listen on IPv6 too, where the host has it.
listen6=""
[ -f /proc/net/if_inet6 ] && listen6="    listen [::]:${PORT};"

esc() { printf '%s' "$1" | sed 's/[&|\\]/\\&/g'; }
sed \
	-e "s|__UPSTREAM__|$(esc "$upstream")|g" \
	-e "s|__PORT__|$(esc "$PORT")|g" \
	-e "s|__RESOLVER__|$(esc "$resolver")|g" \
	-e "s|^__LISTEN6__$|$(esc "$listen6")|" \
	"$TEMPLATE" | awk -v t="$trusted" '{ if ($0 == "__TRUSTED__") printf "%s", t; else print }' >"$CONF"

if ! nginx -t -c "$CONF" -q; then
	echo "telly: the generated nginx config is invalid (see above)" >&2
	exit 1
fi

echo "telly: serving on :${PORT}, JioTV Go at ${upstream}"
if [ $# -eq 0 ]; then
	set -- nginx -c "$CONF" -g "daemon off;"
fi
exec "$@"
