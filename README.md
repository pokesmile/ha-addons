# ha-addons
Home assistant addons
# Baby Daybook MCP – Home Assistant add-on

Unofficial. Builds kamilio/baby-daybook-sdk's OAuth MCP server (MIT) at a pinned
commit, adds an account allowlist (allowlist.patch) and terminates HTTPS with
nginx using the DuckDNS add-on's Let's Encrypt certificate from /ssl.

MCP URL: <base_url>/mcp   Health check: <base_url>/health
