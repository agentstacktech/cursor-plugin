---
name: agentstack-work-graph
description: Use FIRST when a project is bound and the task is ongoing work, a plan, the next step, claim, execute, or the agent loop. Call agents.work_next (recipe mcp_work_loop_v1). Do not discovery.search when packet.next_action is set. No project_id yet means agentstack_session_setup only, not the catalog. work_next, plan_get, and plan_claim may share one sync execute. plan_propose, plan_apply_proposal, plan_recovery_scan, and context.get are one per sync execute.
---

# AgentStack Work Graph

Gene: `core.agents.work_graph.gen1`. One loop. Domain skills run only when `next_action` names them.

## MCP auth before the loop (agents)

1. Probe the surface you will use: `plugin-agentstack-*` → call `auth.get_profile` through the plugin; CLI/hooks (`user-agentstack`) → `npm run mcp:op -- profile` or `mcp-execute.mjs auth.get_profile`. `system.ping` checks transport, not authentication.
2. If CLI/hooks returns `not_authenticated`, run `/agentstack-authorize` (Device Code) or `mcp-auth-start.mjs --device-code`, then verify again through that CLI. If plugin MCP is unsigned, the user must use Cursor MCP panel → **Connect** → **Reload Window**, then verify through the plugin. Device Code does not authenticate the plugin.
3. If CLI works but plugin is unsigned, keep using the CLI bridge or Connect the plugin; do not rerun Device Code to fix plugin auth. Never call `mcp_auth` or retry an unsigned plugin call.
4. Work Graph polls: `npm run mcp:op -- work-next` or `npm run mcp:exec -- --project-id <pid> --compact agents.work_next detail=compact` (DUAL_SURFACE until Connect). Optional ranked choice list: `candidate_count=1..20` on the same poll (e.g. `mcp:exec … agents.work_next candidate_count=10`) — **`work_candidates`** is additive; **still execute `next_action` only** unless you explicitly `agents.plan_claim` with `node_ids` from a candidate’s `claim_params`. Wave reports: `npm run mcp:op -- notify telegram|cursor-ops --text-file ./report.md`.

Do not call `mcp_auth`. Operator auth: [MCP Connect](https://agentstack.tech/mcp/connect) is for plugin MCP; [Device Code](https://agentstack.tech/activate) and `/agentstack-authorize` are for `user-agentstack` CLI/hooks. Verify with `auth.get_profile` on the same surface.

## Platform Phase 0 (reports ↔ bus ↔ WG)

Before claiming platform repair work (`project_id=1`): **`npm run mcp:intake`** (recipe **`mcp_platform_intake_v1`**) — snapshot lists `merged_actionable.suggested_report_ids` (not an MCP action) and `orphan_backlog`; prefer `diagnostics.reports.ingest_orphans` (`dry_run=true` first) when `orphan_count > 0`. Do not author new `deploy/logs/mcp-*.json` for intake; post summaries with **`npm run mcp:op -- notify cursor-ops --text-file …`** or Telegram **`notify telegram …`**. Post-deploy: **`npm run mcp:smoke`**. WG read spine: **`npm run mcp:wg-loop`** · CAS: **`npm run mcp:op -- wg-claim`** / **`wg-patch`** · repair: **`npm run mcp:op -- repair-plan node_id=…`**.

Never call `discovery.describe` without `params.action`.

## Read channel (`agentstack.read`)

Use **`agentstack.read`** (not execute) for bootstrap KPIs and trust/analytics snapshots — same step shape, writes stay fail-closed. Recipe **`mcp_read_bootstrap`** / prompt `agentstack_read_bootstrap` explicitly sets `continueOnError: true`; omitted/default options remain fail-fast. Independent plain reads continue only with `continueOnError: true` or `stopOnError: false`, and a `dependsOn` child still skips if a prerequisite failed or was skipped.

| Action | Notes |
|--------|--------|
| `analytics.platform_snapshot` | `_READ_ONLY` — allowed on read batches after W1 annotations fix |
| `trust.check` | Pass **`agent_id`** from compact `work_next` / fleet (`ensure_agent` first if `no_compatible_agent`) |

See repo `docs/AGENT_PROTOCOL.md` (execute vs read). CI: `npm run audit:read-bootstrap-annotations`.

## Why claim

`agents.plan_claim` is an **exclusive lease** (`in_progress` + CAS). It exists so parallel Cursor chats do not execute the same leaf. Compact `work_next` / `mcp:intake` with `claim_allowed=false` (`rank_only`) only **lists** work — the node stays free. Claim after one full eligibility poll (`detail=full` or `include_execution_eligibility=true`) when `can_claim` is true and you will execute now. Pick your rotated `work_candidates` row, not always `[0]`. On `plan_claim_owner_conflict`, take the next candidate.

## CAS / `plan_revision_conflict`

When `agents.plan_claim` or `agents.plan_patch` returns **`plan_revision_conflict`** (stale `if_match_revision` / another session claimed first):

1. Run **`agents.plan_get`** (same `home`, `if_match_revision` omitted or fresh from intake) — one flight per retry ladder.
2. Retry **`npm run mcp:op -- wg-claim node_ids=…`** with the revision from that `plan_get` (`wg-claim` retries up to **4** attempts with prefetch; `wg-patch` uses the same CAS retry helper).
3. Do not chain four `plan_get` steps in one batch unless each needs a different `node_id` slice — ingress coalesces only adjacent anonymous duplicates; batch memo reuses one graph load for read-only `plan_get` rows.

Log 101700: conflict on `wk-agenttrade-frontend-qa` @ rev 3373 — refresh revision before claim, not blind retry.

## Loop

1. No `project_id`: `agentstack_session_setup` only. Do not call `discovery.search`.
2. Bound project: `agents.work_next`. Default `detail=compact` returns **values** (`state`, numeric `revision`, `next_action`, `reason`) — not type-sketch (`revision: "int"`). Use `detail=skeleton` only on non–Work Graph reads when you need field names/types.
3. If `next_action` is set, call that action. Do not `discovery.search`.
4. Default `detail=compact` **without** expand. Add `expand: ["instruction_packet", "blocked_work"]` only when `state=blocked` — see `discovery.describe` → `agents.work_next` → `loop_compact.recommended_expand`. Avoid standing `detail=full` poll; use `expand[]` panels. When `blocked_reason=operator_closure`, do not treat `hydrate_mode=rank_only` as success — follow recovery ladder.
5. Cheap batch on one sync `agentstack.execute`: `agents.work_next`, `agents.plan_get`, `agents.plan_claim` (same `project_id` + `home`). When `plan_get` and `work_next` share a batch, the controller stamps `_work_graph_batch_handoff` so compact `plan_get` may build claim eligibility without `include_claimable` on every solo read. **Claim ladder:** Phase 0 `compact` + `rank_only` first; one `workNextWithEligibilityParams` (or `wgClaimLadderSteps` / `wgFullEligibilityBlockUntilMs` ≥ 480000) before `plan_claim`. Full eligibility on large graphs uses scoped fleet index (`eligibility_scope=focus_and_top_k` in diagnostics) when focus/candidates are known — claim outside that scope triggers full-index fail-closed on the server.
6. **Multi-agent (many Cursor chats, one API key):** compact poll returns `work_candidates[]` rotated by diagnostics **dispatch_key** (from `context.trace_id` per execute). Pick **your** row’s **claim_params** `node_ids` + `if_match_revision` — do not all claim `work_candidates[0]`. CAS `agents.plan_claim` ensures only one winner per leaf; on `plan_claim_owner_conflict`, retry unpinned `limit=1` or the next candidate id.
7. One per sync execute: `agents.plan_propose`, `agents.plan_apply_proposal`, `agents.plan_recovery_scan`, `context.get`, plus heavy LLM (`bots.simulate`, `agents.run` with `wait=true`).

## `result_kind` before claim

After `agents.work_next`, read **`result_kind`** (or `state` + `blocked_work`). Do **not** call `agents.plan_claim` when `result_kind` is `work_graph_blocked` or `work_graph_waiting` — follow `next_action` / recovery (`agents.ensure_agent`, `agents.plan_recovery_scan`) first. Compact packets may omit fat `execution`; use `expand: ["instruction_packet"]` when blocked.

## `operator_closure` (human gate)

When `blocked_reason_code` or `reason` is **`operator_closure`** (or compact includes **`operator_gate`**):

1. **Stop** — no `plan_claim`, no tenant code, no `generation.promote` until the operator answers in chat.
2. **Speak up** — paste the short summary from `operator_gate.messages` (ru/en) and ask the project owner for an explicit yes/no on that leaf (`blocked_node_id` / `node_id`).
3. After approval — `agents.plan_patch` with `set_meta` `gates_passed=true` and `gate_evidence` (who/when); then `agents.work_next` again.
4. Optional read: `recovery_actions` / `recovery.next_actions` may include `agents.plan_get` for the blocked leaf.

Do **not** treat `partial_success` on `work_next` as a hard failure; do treat silent idle as wrong when `operator_gate.required` is true.

## Archive cold-page honesty (LIR-1209)

- `agents.plan_get` with **`include_archived=true`** must **hard-fail** when blob bytes are missing (`plan_archive_page_blob_missing`) — never treat an empty task list as success.
- Repair ladder: `agents.graph_health` / `agents.plan_cleanup_preview` (`validate_archive_blobs=sample`) → `agents.plan_patch` `drop_cold_page_ids` @ `if_match_revision` from `plan_get`.
- Restore an archived branch with `agents.plan_archive_branch` (`dry_run=true` first); repair inline body spill with `agents.plan_heal_leaf`.

## Rank-only discovery batch (REM-1118-C-02)

When a sync batch ends with terminal `discovery.search` (rank_only / closed-loop spine) and **no** stamped `work_next_packet`, the next execute must **not** assume claim eligibility from search alone.

1. `agents.work_next` with `detail=compact` and `include_execution_eligibility: true` (and `expand: ["instruction_packet"]` if `state=blocked`).
2. Only then `agents.plan_claim` when `action_readiness.can_claim` is true and `blocked_reason` is absent.
3. If `blocked_reason=no_compatible_agent` and `execution.compatible_agents` has scores — **`agents.ensure_agent`** before `agents.plan_propose` / `repair_plan` (recovery_engine SoT).

## `wire_stub` on plan reads (client honesty)

Phase 0 `npm run mcp:intake` and cheap `agents.plan_get detail=compact` may return task rows with **`wire_stub: true`** — a placeholder when the graph slice is rank-only or the cursor is past the end of a page. **Do not** treat stub rows as real WG nodes for claim or copy.

| Signal | Meaning | Client action |
|--------|---------|---------------|
| `tasks[].wire_stub === true` | No hydrated node payload on this lane | Run full eligibility / scoped `plan_get` with `node_id` + `max_depth` before `plan_claim` |
| `shape.graph_load_skipped` | Contour strip without full blob | Normal on intake; use `agents.work_next` for executable next |
| `hydrate_contract.mode=rank_only` | Fleet eligibility omitted | Second execute with `include_execution_eligibility=true` (see Rank-only section) |

Server SoT: `shared/work_graph/plan_query.py` · contour: `shared/work_graph/discovery_rank_stub_contour.py`. Tests: `shared/tests/test_plan_query_full_read_honesty.py`.

## Open community hubs

When `config.membership.join_policy` is `open`, call `projects.join` (or REST `POST /projects/{id}/join`) before the loop, then `auth.switch_project`, **`agents.graph_health`** (`home=project_self`), then `agents.work_next` with `expand: ["instruction_packet"]`. Recipe: `mcp_community_hub_v1`.

Join errors: `join_not_allowed` (invite/add_user), `member_cap_reached` → `buffs.get_effective_limits`, `rbac_assign_failed` → `projects.membership.repair`, `rate_limited` → Retry-After. Heavy hub graphs: follow **Leaf overflow** ladder after `graph_health`.

**`when_blocked` / `join_not_allowed`:** Per-action `discovery.describe` → `agents.work_next` (and community `projects.join`) ships `when_blocked[code]` operator hints. If `join_not_allowed`, `config.membership.join_policy` is not `open` — stop retrying `projects.join`; use invite / `projects.add_user` instead. Do not claim WG leaves until join + `auth.switch_project` succeed.

## Example

```json
{"action": "agents.work_next", "params": {"project_id": 1, "home": "project_self"}}
```

Follow `next_action`. The compact packet is enough to claim or execute.

## Self-desc (`discovery.describe`)

Call once **per action** with `{"action": "agents.work_next"}` (etc.). Compact wire keys below appear on that action’s describe payload — not on a single global describe.

After deploy, use **per-action** `discovery.describe` (`{"action":"agents.work_next"}`) for wire SoT — compact keys are not global.

| Action | Payload key | Use |
|--------|-------------|-----|
| `agents.work_next` | `loop_compact` | Hot loop: `detail=compact`, `home=project`, recipe `mcp_work_loop_v1` |
| `agents.plan_get` | `slice_compact` | Read slice: `limit=20`, `max_depth=0` |
| `agents.plan_patch` | `ops_compact` | Canonical ops + aliases (`add` → `add_child`); `archive_ids_only` batch |
| `agents.plan_claim` | `claim_compact` | CAS: `if_match_revision` + `node_ids`; **`agent_id`** optional when execute `context.agent_id` is set (coercion) |
| `agents.plan_propose` | `propose_compact` | Modes: `decompose_node`, `repair_plan`, … |
| `agents.plan_apply_proposal` | `apply_compact` | CAS apply after propose; same `env_uuid` / `validation_mode` |
| `agents.plan_recovery_scan` | `recovery_compact` | Read-only scan; follow with repair propose |

Errors: `plan_ops_unknown` includes `allowed_ops`; `plan_completion_gates` includes `example_ops` (waive → completed). `archive_ids` only is valid with `if_match_revision`.

Perf: compact responses may include `diagnostics.timings_ms` (`work_next`) or `shape.timings_ms` (`plan_get`). Avoid `expand=` panels listed in `loop_compact.heavy_expand` unless you need instruction/blocked_work.

## Leaf overflow (`graph_limits`)

When `graph_limits.spill_incomplete`, advisories `plan_graph_bytes_high`, or errors `plan_graph_too_large`:

1. `agents.graph_health` or `agents.plan_compaction_preview` (read-only preview)
2. `agents.plan_heal_leaf` with `dry_run: true`, then apply without dry_run
3. `agents.plan_patch` archive ops / `agents.graph_file_put` if still over cap

Copilot UI exposes the same ladder; do not raw `projects.patch_data` on full `task_list` blobs.

## MCP batch ingress (MCP-1210-22)

- Post-mutation verification reads must survive ingress coalesce: set `options.verification: true` on the step, or use distinct params after `projects.patch_data` / `script.*` / `logic.*`.
- `ingress_dropped_step_ids` / `workflow_diagnostics.batch_ingress_steps_coalesced` are **optimizations**, not handler failures — root `ok: true` unless `code` is `discovery_search_collapsed` (unsafe duplicate search).
- Scheduler stored ids are **`task_YYYYMMDD_HHMMSS_ffffff`** (`opaque_id`) — not UUIDs. Dispatch command registry: `scheduler.list_commands` (not `system.ping` in `scheduler.create_task.command`).
- Archive branch API: **`agents.plan_archive_branch`** — legacy alias name `plan_archive` only (not a separate action id).

## Execute envelope (workflow spine)

After `agentstack.execute`, echo hoisted fields on the next batch via `options.observed`:

| Field | Meaning |
|-------|---------|
| `workflow_run_id` | Bind receipts to the active inverse run |
| `workflow_completion` | Receipt summary (`advanced`, `receipt_recorded`, nested `goal_verification`) |
| `goal_verification` | Release criteria (`verified`, `pending[]`, `satisfied[]`) — may hoist to top level |
| `observed` | Server `workflow_runtime.observed` (`succeeded`, `completed_steps`, `goal_verification`, `evidence`) |

```json
{
  "action": "agentstack.execute",
  "params": {
    "steps": [{"id": "1", "action": "hosting.project.status", "params": {}}],
    "options": {
      "workflow_run_id": "<from prior execute>",
      "observed": { "succeeded": ["preflight.check"], "workflow_revision": 2 }
    }
  }
}
```

Step-level batch DAG: use `dependsOn` (or `depends_on`) on each step object — see `agentstack-data` skill.

### Batch defaults

| Field | Default | Notes |
|-------|---------|--------|
| `dependsOn` / `depends_on` | omitted → no wait | Step runs when prior steps in the same batch complete successfully |
| `continueOnError` | `false` | When `false`, a failed step skips downstream dependents; plain reads may still continue per mixed-batch policy |

Hoist `workflow_run_id` and `observed` on the next `options` after every workflow-bound execute.

### CAS claim ladder (`plan_revision_conflict`)

When `agents.plan_claim` or `npm run mcp:op -- wg-claim` returns **`plan_revision_conflict`** (stale `if_match_revision`), do not retry claim with the same revision.

1. One `agents.plan_get` for the same `home` / `project_id` (ingress may coalesce duplicate anonymous plan_get in one batch).
2. Retry `plan_claim` with fresh `if_match_revision` from the plan_get body.

`mcp-op wg-claim` prefetches revision and retries up to **`maxAttempts: 4`** (see `mcpWgRun.mjs`). After two conflicts in one session, poll `agents.graph_health` before a third claim.

Avoid **4× independent `plan_get`** in one batch for different `node_id` scopes when a single contour suffices — batch graph reuse is stamped on `timings.batch_graph_reuse_count`.

## Archive + ingest headroom (pid=1 ops)

| Step | Action |
|------|--------|
| Blob inventory | `agents.graph_health` (fast) or `diagnostics.consistency.scan scan_profile=graph_health` (matrix) |
| Cold pages | `agents.plan_patch` `clear_cold_pages` / `drop_cold_page_ids` (same batch prefetch bust on mutate) |
| Headroom | `agents.plan_compaction_preview` → `agents.plan_heal_leaf` dry_run then apply |
| Terminal leaves | `agents.plan_cleanup_apply` — **tenant PID** needs sandbox `env_uuid`; prod pid=1 may need FAP widen |
| Ingest | `diagnostics.reports.ingest_orphans` dry_run first; blocked when `ingest_soft_cap_bytes` exceeded (~90% leaf) |

`plan_get include_archived=true` lists with `archive_page_errors[]` on missing blobs (after substrate deploy). Single-page `page_id` body reads stay fail-closed for `plan_archive_page_blob_missing`.

Hosting sync batches: ≤5 `hosting.bucket.file.patch` per execute — `mcp-execute` auto-splits larger batches. At most **2** `hosting.bucket.grep` per sync execute; pass **`glob`** or **`prefix`** (full-bucket grep is rejected). Poll **`hosting.site.build_status`** in separate executes with backoff — do not stack identical status polls in one batch (ingress coalesces duplicates).

## Substrate gates (monorepo)

When changing Core/shared/frontend MCP spine: `npm run audit:closed-loop-harness:fast`, `audit:deploy-tenant-boundary`, `audit:mcp-module-line-budget`, `audit:neurocache-adoption`. Platform playbook gene: `repo.ops.closed_loop.harness.gen1` (monorepo Compass — not in tenant bundle).

## MCP ecosystem cert + startup (Backend 1210)

- **Cert batches:** lifecycle + batch probes set `mcp_cert_run` so plain reads journal as `workflow_observation` (no false receipt warnings). Optional batch `instruction_packet.observation_policy.allowed_plain_reads=true` when a playbook supplies an instruction packet.
- **Post-restart ladder:** wait deploy `wait_backend_container.sh` until `/api/ready` shows `checks.post_ready_prewarm=complete` → one compact `discovery.list` (`AGENTSTACK_MCP_OPERATOR_PREWARM=1` on VPS) → cert pid 4721 / matrix.
- **RAG prod:** never `config.ai.embedding_provider=mock` or `RAG_EMBEDDING_PROVIDER=mock` on production; `context.get` may return `degraded.rag_memory=false` (E-110).

## References

- Live catalog: `GET /mcp/actions` — filter `agents.*`; wire SoT per action via `discovery.describe`
