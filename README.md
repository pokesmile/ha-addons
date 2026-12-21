# ha-addons
Home assistant addons
# Baby Daybook MCP – Home Assistant add-on

Unofficial. Builds kamilio/baby-daybook-sdk's OAuth MCP server (MIT) at a pinned
commit, adds an account allowlist (allowlist.patch) and publishes it to the
internet with its own Tailscale Funnel (no port forwarding, no DuckDNS).

Setup: create an auth key in the Tailscale admin console (Settings > Keys),
paste it into the add-on's tailscale_authkey option and start the add-on.
The log prints the public MCP URL, e.g. https://baby-daybook.<tailnet>.ts.net/mcp
