---
name: agentstack-authorize
description: Authorize AgentStack CLI/hooks via Device Code. Writes ~/.cursor/mcp.json; plugin MCP still requires Cursor Connect.
---

# /agentstack-authorize

One-shot Device Code sign-in for `user-agentstack` CLI/hooks. This command writes `~/.cursor/mcp.json`; it does **not** authenticate `plugin-agentstack-*`. For plugin MCP, the user must separately click **Connect** in Cursor's MCP panel and Reload Window (G-A174). Do **not** ship an empty `${AGENTSTACK_ACCESS_TOKEN}` in plugin `mcp.json`.

Do **not** ask which scopes. Do **not** paste an API key. Do **not** call tenant `auth.login`.

## Steps

1. Prerequisite: Node.js on PATH (`node -v`). If missing, stop and say so.
2. Resolve the plugin root (directory with `hooks/scripts/device-code.mjs` — typically `~/.cursor/plugins/local/agentstack` or the marketplace install path).
3. Run immediately (cwd = plugin root, or pass an absolute script path):

```bash
node ./hooks/scripts/device-code.mjs --scope-preset=full
```

4. The script prints `Open:` + `Code:`, opens `https://agentstack.tech/activate?user_code=…`, and polls until approved. New agent chats may auto-start Device Code via `sessionStart --from-hook` for a placeholder, expired PAT, or `service_caps=null` in `user-agentstack`. A missing Bearer is Connect-first for plugin MCP; it only auto-starts Device Code when `AGENTSTACK_AUTO_DEVICE_LOGIN_UNSIGNED=1` is set. Opt out with `AGENTSTACK_DISABLE_AUTO_LOGIN=1`.
5. After success: tell the user **Developer: Reload Window**. This authorizes `user-agentstack` from `~/.cursor/mcp.json`. To use **plugin AgentStack MCP**, the user must separately click **Connect** in the Cursor MCP panel.
6. If `projects.get_projects` returns more than one tenant workspace, persist the chosen id to `~/.cursor/agentstack-project` and keep `X-Project-ID` off ecosystem `1`.
7. Smoke the CLI/hooks surface with `mcp-execute.mjs auth.get_profile`. If using plugin MCP, run `auth.get_profile` through the plugin after Connect. `tools/list` and `system.ping` alone verify transport only.

## Recovery

- **`authorization_pending`** — keep polling (not an error).
- **`expired_token` / code expired** — re-run this command (do not invent a new OAuth client).
- **Limit exceeded / `invalid_grant`** — Device Code authorizes `user-agentstack` and is separate from plugin Connect. On current prod a Profile user key still counts as Free `1/1`: revoke the extra key at https://agentstack.tech/user/profile?tab=api, retry once, Reload. If it persists, `/agentstack-diagnose`.
- **`service_caps_required_in_prod`** — old user PAT with `service_caps=null`. This command mints a Device Code token with explicit caps for `user-agentstack`; plugin MCP still requires Connect separately.
- **Browser did not open** — print the Activate URL + user code.
- **MCP still missing in the plugin panel** — Reload Window. Plugin 0.4.18 ships URL-only `mcp.json`. Click **Connect**. If Connect fails, this command still writes `user-agentstack`.

## Related

- `/agentstack-status` — auth + profile + pin (everyday).
- `/agentstack-login` — re-login, switch project, or a narrower `--scope-preset`.
- `/agentstack-init` — first-time bootstrap (SDK scaffold + matrix) after auth.
- `/agentstack-diagnose` — deeper table (hooks, snapshot, surface).
