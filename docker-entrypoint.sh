#!/bin/sh
# Fail early with a readable message instead of a Caddy config error.
set -e

if [ -z "${JIOTV_UPSTREAM}" ]; then
	echo "telly: JIOTV_UPSTREAM is not set." >&2
	echo "telly: set it to where JioTV Go runs, e.g. JIOTV_UPSTREAM=http://192.168.1.20:5001" >&2
	exit 1
fi

echo "telly: serving on :${PORT:-8080}, JioTV Go at ${JIOTV_UPSTREAM}"
exec "$@"
