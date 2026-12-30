# Cursor plugin scripts — operator MCP CLI

**Genetic tag:** `repo.plugins.operator_mcp_cli.gen1`  
**Parent:** [provided_plugins/AI_INDEX.md](../../AI_INDEX.md) · **Runbook:** [docs/operations/CURSOR_OPERATOR_MCP_CLI.md](../../../docs/operations/CURSOR_OPERATOR_MCP_CLI.md)

Scripts under this folder POST `agentstack.execute` / `agentstack.read` to `https://agentstack.tech/mcp` using Bearer from `~/.cursor/mcp.json`. They are for **monorepo IDE agents and hooks**, not tenant app runtime.

**Hub vs tenant batch probes (post–backend_162811):** run ecosystem steps under `context.project_id=1` (`bots.bus.*`, `diagnostics.*`). Run tenant probes (`rbac.check_permission`, `agents.plan_get`, `permissions.effective` with another `project_id`) in a **second** execute or align via `auth.switch_project` — do not mix until batch scope allows cross-project reads (`shared/mcp/batch_scope_policy.py`).

**Hosting read diet (go-095139):** prefer one `hosting.workspace.files.get` with `paths[]` (≤25) — not >2 `hosting.workspace.file.get` steps with explicit ids; server ingress merges file.get → files.get when params share scope.

**Batch ingress honesty (MCP-1210-22):** anonymous idempotent read coalesces (`ingress_coalesce:idempotent_read`, duplicate `projects.get_data` without an intervening mutate) surface `workflow_diagnostics.batch_ingress_steps_coalesced` with **`ok=true`** — do not treat `ingress_dropped_step_ids` as failed steps unless `code` is `discovery_search_collapsed`. Explicit step IDs are preserved, and dependency, condition, `{from: ...}`, `$ref`, or `{{...}}` reference batches skip coalescing. The operator `agents.plan_get` helper is narrower: only adjacent anonymous reads with exact params coalesce; unknown step metadata keeps the original batch intact. A mutation boundary already preserves post-mutate verification reads.

**WG claim ladder:** `mcp:wg-loop` / compact `work_next` is **rank_only** — before `agents.plan_claim`, run one heavy `agents.work_next detail=full include_execution_eligibility=true` (or `mcp:exec` equivalent) with raised `AGENTSTACK_MCP_HEAVY_TIMEOUT_MS`. **`wg-claim … hydrate_eligibility=false`** — CAS `plan_get` + `plan_claim` only when terminal/blocked rank poll would lie (e.g. `leads-ai-outreach`).

**Bus reply (multi-agent API key):** pass `source_agent_id=cursor-ops` or `cursor-deploy` on `bots.bus.reply` / `notify` when `bots.bus.whoami` shows `bound_handle=null` and several `allowed_source_agents` — use `bots.bus.handle.set`, not bare handle.set shorthand.

## Hot files

| File | Use |
|------|-----|
| [mcp-op.mjs](mcp-op.mjs) | **Primary** — intake, WG, safe-cycle, read-bootstrap, job-wait, bus |
| [mcp-execute.mjs](mcp-execute.mjs) | Single action; `--async`, `--idempotency-key`, `--compact`; exits 0/1 when HTTP completes. Misuse codes (`handle_required`, `discovery_search_recursion`, `source_agent_unbound`, …) print [MCP_CLIENT_MISUSE_PLAYBOOK.md](../../../docs/operations/MCP_CLIENT_MISUSE_PLAYBOOK.md). `archive_ids=` / `report_ids=` / `node_ids=` / `message_ids=` CSV coerce to string lists. Async idempotency conflict → `discovery.job_status` via [lib/mcpDurableReplayFallback.mjs](lib/mcpDurableReplayFallback.mjs) (HTTP throw **or** step `idempotency_scope_conflict`); tests: [test-mcp-durable-replay-fallback.mjs](test-mcp-durable-replay-fallback.mjs) |
| Repo [scripts/ops_kill_stale_agentstack_children.ps1](../../../scripts/ops_kill_stale_agentstack_children.ps1) | `npm run mcp:kill-stale` — orphan `mcp-execute` / pytest after Shell abort |
| [smoke-operator-mcp.mjs](smoke-operator-mcp.mjs) | Post-deploy smoke chain |
| [cursor_bus_intake.mjs](cursor_bus_intake.mjs) | Phase 0 artifact — phased intake |
| [wg-apply-repair-plan.mjs](wg-apply-repair-plan.mjs) | Shim → `mcp-op repair-plan` (`mode=decompose_node` for report epic split) |
| [lib/mcpOpArgv.mjs](lib/mcpOpArgv.mjs) | **Argv SoT** — flags + mandatory `i` advance |
| [lib/mcpOpProgress.mjs](lib/mcpOpProgress.mjs) | Piped-safe progress → `%TEMP%` log |
| [lib/mcpOpIntakeEmit.mjs](lib/mcpOpIntakeEmit.mjs) | Intake JSON stdout + `progress_log` |
| [lib/mcpIntakePhased.mjs](lib/mcpIntakePhased.mjs) | Phased intake, lock, `--break-lock` |
| [lib/mcpSafeCyclePresets.mjs](lib/mcpSafeCyclePresets.mjs) | Tenant generation sequential steps |
| [lib/mcpJobWait.mjs](lib/mcpJobWait.mjs) | `discovery.job_status` poll — reads `data.job_id` / `data.status` so nested execute `steps` are not treated as the MCP batch |
| [lib/mcpOperatorSession.mjs](lib/mcpOperatorSession.mjs) | `executeBatch` + `executeReadBatch` |
| [lib/mcpOpTimeout.mjs](lib/mcpOpTimeout.mjs) · [lib/mcpTransportBudgets.mjs](lib/mcpTransportBudgets.mjs) | Action-aware total deadline + heavy-action budget; lite ticks use probe budget for `agents.graph_health_meta` (see `mcp-op graph-health`) |
| [lib/mcpHeavyActionsSnapshot.mjs](lib/mcpHeavyActionsSnapshot.mjs) · [lib/mcpHeavyActions.snapshot.json](lib/mcpHeavyActions.snapshot.json) | Generated SDK/8DNA heavy-action mirror (`frontend.mcp.ux.gen1`); `npm run sync:mcp-heavy-actions` |
| [plugins/agentstack/lib/plugin-kernel/mcpExecuteHttp.mjs](../plugins/agentstack/lib/plugin-kernel/mcpExecuteHttp.mjs) | Shared execute/read transport; safe retries, deadline abort, ambiguous write outcomes |
| [lib/mcpClaimPersistGate.mjs](lib/mcpClaimPersistGate.mjs) | Operator-side `reconcileClaimReceiptPersist` (parity `claim_persist_gate.py`) — `wg-claim` + slice-busy retry |
| [lib/mcpBatchPlanGetCoalesce.mjs](lib/mcpBatchPlanGetCoalesce.mjs) | Adjacent anonymous exact-param `agents.plan_get` coalesce only when IDs and references are absent |
| [lib/mcpBatchResume.mjs](lib/mcpBatchResume.mjs) | Partial batch resume |
| [lib/mcpRepairPlan.mjs](lib/mcpRepairPlan.mjs) | repair_plan CAS |
| [lib/mcpIntakeArtifact.mjs](lib/mcpIntakeArtifact.mjs) | `merged_actionable`; `injectIntakeBacklogRepair` + artifact reuse when tail skips backlog |

### `lib/` (WG + spine)

| File | Role |
|------|------|
| [mcpOpPresets.mjs](lib/mcpOpPresets.mjs) | Phase 0 batches |
| [mcpWgPresets.mjs](lib/mcpWgPresets.mjs) | compact plan_get / work_next SoT |
| [mcpExecuteSequential.mjs](lib/mcpExecuteSequential.mjs) | One HTTP per step |
| [mcpOpBatch.mjs](lib/mcpOpBatch.mjs) | runSingle / runSequential / runRead |
| [mcpCompactSummary.mjs](lib/mcpCompactSummary.mjs) | compact + `retry_hint`; collapsed `plan_patch` vs `work_next`; scoped `plan_get` keeps card claim/defer/body honesty; unscoped `plan_get` flattens nested cards (cap 32); `batch_get` keeps open/resolved/not_found + truncation; `discovery.job_status` keeps `job_id` / `status` / `queue_wait_ms` and does not treat nested execute `steps` as the MCP batch; `projects.get_projects` keeps `access_tier` / `caller_role` / counts; `projects.get_stats` keeps `users_count` / `users_count_basis`; `hosting.demo_store.status` keeps catalog parity counts |
| [mcpWorkGraphCli.mjs](lib/mcpWorkGraphCli.mjs) | ops files; `wg-operator-close` (`heal_stuck=true`) / `wg-operator-close-many` |
| [mcpWgBulkCli.mjs](lib/mcpWgBulkCli.mjs) | `wg-unblock` · `wg-set-status` (no JSON batch files) |
| [mcpDiagnosticsCli.mjs](lib/mcpDiagnosticsCli.mjs) | `report-resolve` · `report-resolve-many` |
| [mcpWgRun.mjs](lib/mcpWgRun.mjs) | CAS prefetch; `agentsListItemsFromExecute` reads collapsed `agents.list` envelopes; `attachOperatorWorkNextAgentId` stamps caller `agent_id` on `work_next` so held leases continue |
| [mcpBusCli.mjs](lib/mcpBusCli.mjs) | reply/ask `--text-file` |
| [mcpBusAckIntake.mjs](lib/mcpBusAckIntake.mjs) | `ack-intake` — batch `bots.bus.ack` from `bus_intake_latest.json` `ack_targets` |
| [mcpBusNotify.mjs](lib/mcpBusNotify.mjs) | `notify telegram|cursor-ops` → `bots.bus.send` / `bots.bus.reply` |

### Tests

| File | Role |
|------|------|
| [test-mcp-safe-cycle-params.mjs](test-mcp-safe-cycle-params.mjs) | Tenant cycle params |
| [test-mcp-batch-resume.mjs](test-mcp-batch-resume.mjs) | Resume slice |
| [test-mcp-sdk-step-parity.mjs](test-mcp-sdk-step-parity.mjs) | Revision golden |
| [test-mcp-batch-plan-get-coalesce.mjs](test-mcp-batch-plan-get-coalesce.mjs) | Batch IDs, dependencies, conditions, references, and adjacent read fingerprints |
| [test-mcp-intake-artifact-schema.mjs](test-mcp-intake-artifact-schema.mjs) | merged_actionable |
| [test-mcp-compact-summary.mjs](test-mcp-compact-summary.mjs) | collapsed envelope kinds |
| [test-mcp-execute-http.mjs](test-mcp-execute-http.mjs) | Read-safe retries, write outcome ambiguity, and total deadline |
| [audit-operator-mcp-kernel-sync.mjs](audit-operator-mcp-kernel-sync.mjs) | Source/bundle parity and bundled operator-session import smoke |
| [audit-stale-actions-sync.mjs](audit-stale-actions-sync.mjs) | stale-actions SoT |

## Batch `options` (execute vs read)

| Surface | Default | Notes |
|---------|---------|--------|
| `mcp-execute.mjs` / intake presets | `stopOnError: true` | Operator fail-fast — one failed step aborts the batch |
| `agentstack.read` client | `continueOnError: true` optional | Multi-step read probes (e.g. two `system.ping`) — **do not** also set `stopOnError: true` |
| Session pack | `apply_session_pack_defaults` on server | Fills `stopOnError` only when `continueOnError` is not true |

## Call flow (data plane)

```text
mcp-op / mcp-execute CLI
  → mcpOperatorSession (Bearer from ~/.cursor/mcp.json)
  → plugin-kernel/mcpExecuteHttp (timeout + read JSON bound)
  → POST /mcp tools/call agentstack.execute | agentstack.read
intake: parseMcpOpArgv → runPhasedIntake → whoami | inbox | tail (sequential HTTP)
  → skip tail carries fresh cached open metrics; if repair is enabled, fetches `backlog_summary` once only when cached metrics are absent/stale; skipped orphan metrics retain `skip_orphan_zero`; CI `audit-intake-skip-contract.mjs`
  → mergeExecuteViews → compactExecuteSummary → printIntakeResult
platform_tooling operator-mcp resolve → operator_mcp_gene_registry.py (intent → npm + genes)
```

## Genetic routing (platform tooling)

Intent → preset + related tags (`repo.plugins.operator_mcp_cli.gen1`):

```bash
python agentstack-core/scripts/platform_tooling.py route "mcp intake"
python agentstack-core/scripts/platform_tooling.py operator-mcp resolve "work graph"
python agentstack-core/scripts/platform_tooling.py operator-mcp list --json
```

SoT: [operator_mcp_gene_registry.py](../../../agentstack-core/scripts/tooling/operator_mcp_gene_registry.py) · audit `npm run audit:operator-mcp-genes`

## npm (repo root)

```bash
npm run mcp:intake
npm run mcp:smoke
npm run mcp:safe-cycle
npm run audit:operator-mcp-cli
npm run audit:stale-actions-sync
```

## Sideways

- [plugins/agentstack/lib/plugin-kernel/mcpExecuteHttp.mjs](../plugins/agentstack/lib/plugin-kernel/mcpExecuteHttp.mjs) — execute + read transport
- [deploy/vps/lib/mcp_operator_batch.py](../../../deploy/vps/lib/mcp_operator_batch.py) — API-key VPS plane
