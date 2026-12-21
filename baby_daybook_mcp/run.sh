#!/bin/sh
set -eu
OPTS=/data/options.json
BASE_URL=$(jq -r '.base_url' "$OPTS" | sed 's:/*$::')
CERT="/ssl/$(jq -r '.certfile' "$OPTS")"
KEY="/ssl/$(jq -r '.keyfile' "$OPTS")"
ALLOWED=$(jq -r '.allowed_user_ids // ""' "$OPTS")

for f in "$CERT" "$KEY"; do
  [ -r "$f" ] || { echo "Missing certificate file: $f (is the DuckDNS add-on running?)"; exit 1; }
done

# Generate the server's own keys once and keep them in the add-on's private /data.
umask 077
mkdir -p /data/secrets
[ -s /data/secrets/session.key ] || openssl rand -base64 32 > /data/secrets/session.key
[ -s /data/secrets/signing.key ] || openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 \
  | openssl pkcs8 -topk8 -nocrypt -outform DER | base64 -w0 > /data/secrets/signing.key

[ -n "$ALLOWED" ] || echo "WARNING: allowed_user_ids is empty: any Baby Daybook account can connect."

sed -e "s|__CERT__|$CERT|" -e "s|__KEY__|$KEY|" /etc/nginx/baby-daybook.conf.template > /tmp/nginx.conf
nginx -c /tmp/nginx.conf

export BABY_DAYBOOK_BASE_URL="$BASE_URL"
export BABY_DAYBOOK_DB_PATH=/data/baby-daybook.sqlite
export BABY_DAYBOOK_ALLOWED_USER_IDS="$ALLOWED"
export BABY_DAYBOOK_SESSION_ENCRYPTION_KEY="$(cat /data/secrets/session.key)"
export BABY_DAYBOOK_OAUTH_SIGNING_KEY="$(cat /data/secrets/signing.key)"
export PORT=8080
exec node --enable-source-maps /app/dist/oauth-server.js
