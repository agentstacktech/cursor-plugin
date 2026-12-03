---
name: agentstack-integrations
description: Use when the user wants webhooks, integration recipes, Slack, CRM bridges, inbound hooks, or third-party connectors. Prefer integrations.* MCP actions over new FastAPI routes.
---

# AgentStack Integration Hub

## Decision matrix

| User says | Prefer | Over |
|-----------|--------|------|
| "connect Slack" / "recipe" | `integrations.*` from discovery | Zapier-only glue |
| "inbound webhook" | `integrations.install_recipe` + integrations intake | Raw `app.post('/hook')` |
| "rotate webhook secret" | `integrations.rotate_secret` | Manual env var rotation |

## References

- Gene: `core.integrations.hub.gen1`
- Parity: `docs/ecosystem/REST_MCP_SDK_PARITY.md`

## Live catalog

Discover actions: `GET https://agentstack.tech/mcp/actions` or `/agentstack-capability-matrix`. Do not hard-code action counts.

## Inbox, idempotency, batches (K-5)

- **Staff inbox / delivery failures:** `integrations.inbox.*` + webhook intake — always pass stable `idempotency_key` on replay-safe writes.
- **Recipe install:** one `integrations.install_recipe` per sync batch; follow with `integrations.list_connections` to confirm the created connection - not parallel duplicate installs.
- **Batches:** group unrelated connector probes in one `agentstack.execute` with `stopOnError: false` only when reads are independent; never mix two recipe installs that target the same recipe id.
