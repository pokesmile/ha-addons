#!/bin/sh
set -eu
OPTS=/data/options.json
AUTHKEY=$(jq -r '.tailscale_authkey // ""' "$OPTS")
TS_HOSTNAME=$(jq -r '.tailscale_hostname // "baby-daybook"' "$OPTS")
ALLOWED=$(jq -r '.allowed_user_ids // ""' "$OPTS")
TS="tailscale --socket=/tmp/tailscaled.sock"

umask 077
mkdir -p /data/secrets /data/tailscale

# 1. Tailscale: its own node in your tailnet, state kept in /data.
tailscaled --tun=userspace-networking --statedir=/data/tailscale \
  --socket=/tmp/tailscaled.sock &
i=0
until $TS status --json >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -le 30 ] || { echo "tailscaled did not start"; exit 1; }
  sleep 1
done

if [ "$($TS status --json | jq -r '.BackendState')" = "NeedsLogin" ]; then
  [ -n "$AUTHKEY" ] || { echo "Set tailscale_authkey in the Configuration tab (Tailscale admin > Settings > Keys)."; exit 1; }
  $TS up --authkey="$AUTHKEY" --hostname="$TS_HOSTNAME"
else
  $TS up --hostname="$TS_HOSTNAME"
fi

HOST=""
i=0
while [ -z "$HOST" ]; do
  HOST=$($TS status --json | jq -r '.Self.DNSName // ""' | sed 's/\.$//')
  i=$((i + 1)); [ -n "$HOST" ] || [ "$i" -le 30 ] || { echo "No Tailscale DNS name (is MagicDNS on?)"; exit 1; }
  [ -n "$HOST" ] || sleep 1
done
BASE_URL="https://$HOST"
echo "Public address: $BASE_URL/mcp"

# 2. The server's own keys, generated once.
[ -s /data/secrets/session.key ] || openssl rand -base64 32 > /data/secrets/session.key
[ -s /data/secrets/signing.key ] || openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 \
  | openssl pkcs8 -topk8 -nocrypt -outform DER | base64 -w0 > /data/secrets/signing.key

[ -n "$ALLOWED" ] || echo "WARNING: allowed_user_ids is empty: any Baby Daybook account can connect."

# 3. Local proxy that fixes the Host header, then Funnel on public port 443.
sed -e "s|__HOST__|$HOST|" /etc/nginx/baby-daybook.conf.template > /tmp/nginx.conf
nginx -c /tmp/nginx.conf
timeout 60 $TS funnel --bg 8081 || echo "WARNING: could not turn on Funnel; check that Funnel and HTTPS certificates are allowed in your tailnet."

# 4. Optional Notion mirror for read-only readers (e.g. ChatGPT through Notion).
NOTION_TOKEN=$(jq -r '.notion_token // ""' "$OPTS") \
NOTION_DATABASE_ID=$(jq -r '.notion_database_id // ""' "$OPTS") \
SYNC_BD_EMAIL=$(jq -r '.baby_daybook_email // ""' "$OPTS") \
SYNC_BD_PASSWORD=$(jq -r '.baby_daybook_password // ""' "$OPTS") \
SYNC_INTERVAL_MINUTES=$(jq -r '.sync_interval_minutes // 10' "$OPTS") \
SYNC_DAYS=$(jq -r '.sync_days // 14' "$OPTS") \
  node /app/sync.mjs &

# 5. The MCP server.
export BABY_DAYBOOK_BASE_URL="$BASE_URL"
export BABY_DAYBOOK_DB_PATH=/data/baby-daybook.sqlite
export BABY_DAYBOOK_ALLOWED_USER_IDS="$ALLOWED"
export BABY_DAYBOOK_SESSION_ENCRYPTION_KEY="$(cat /data/secrets/session.key)"
export BABY_DAYBOOK_OAUTH_SIGNING_KEY="$(cat /data/secrets/signing.key)"
export PORT=8080
exec node --enable-source-maps /app/dist/oauth-server.js
