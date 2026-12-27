---
name: agentstack-hosting
description: Use when the user wants to publish a static site, deploy HTML or ZIP, get a live /s/ URL, rollback or promote a site release, push git, push to dev, or delete extra branches. Hosting git remote is named agentstack and the default branch is dev. That is not generation.promote and not git push origin. Prefer hosting.* MCP actions over Vercel or Netlify for MVP on AgentStack.
---

# AgentStack Hosting (Sites)

## Decision matrix

| User says | Prefer | Over |
|-----------|--------|------|
| "publish site" / "host HTML" / "/host-site" | `hosting.site.quick_start`, `hosting.deploy_files` | Vercel / Netlify one-off |
| "single HTML landing" | recipe `mcp_hosting_static_landing_v1` | deploy_files without recipe |
| "read/edit repo `src/` sources" | **`hosting.workspace.file.get`** / **`hosting.workspace.files.list`** — do **not** pass `plane` or `patch_plane` on **`hosting.bucket.file.get`** (validation rejects them). Use bucket file.get only for **built/served** paths on live. | `hosting.bucket.file.get` with `plane=workspace` |
| "edit one CSS/HTML file on /s/" | `hosting.bucket.file.patch` with **`bucket_id`**. Small edit: `search_replace` + `replacements`. Full file: `write_mode=replace` (alias `content`) and `allow_shrink` if shorter. **`patch_plane=live`** is a hotfix on `/s/`. **`patch_plane=workspace`** is the tree `hosting.site.build` compiles (`replace` creates a missing source file). After live-only edits, `hosting.workspace.init` **`mirror_from_live=true`** before the next build. Pass bodies in `--params-file` JSON. | `storage.upload`, editing the primary site when the project has several buckets, or a build that still has the old workspace |
| "React/Vite dist upload" | `hosting.site.import_archive`, `hosting.site.upload_grant` + grant POST; recipe `mcp_hosting_react_dist_v1` for ready `dist/` ZIP | `hosting.deploy_files`, `hosting.storage.import_folder` |
| "ship a game" / "put the code, build, prod" | **AI Builder is off.** Prompt `agentstack_hosting_git_journal`. Put code: `hosting.git.init` + `git push agentstack HEAD:dev` (or `hosting.workspace.file.put`). Build: poll `hosting.site.build_status`. Prod: `hosting.git.promote_branch` `bucket_id` `ref=dev` `target=prod`. Preview `/s/{pid}/{bucket}--dev/`, live `/s/{pid}/{bucket}/` | `ai_builder.build.enqueue`, `ai_builder.publish`, `generation.promote`, `hosting.site.quick_start` |
| "React/Vite sources / GitHub URL" | Same `hosting.site.import_archive` (source ZIP or git `source_url`) → poll `hosting.site.build_status` when response has `job_id`; recipe `mcp_hosting_workspace_build_v1` | Client-side `npm run build`; separate `pull_upstream` without import |
| "deploy ZIP" / "static site" | `hosting.site.import_archive` or `hosting.site.upload_grant`; CLI `agentstack hosting deploy --zip` | `hosting.deploy_files` (no unzip), Custom S3 |
| "rollback" / "promote release snapshot" | `hosting.release.list` → `hosting.release.promote` with **`release_uuid`** (immutable snapshot trees) | `hosting.git.promote_branch` (journal dev→prod bytes) |
| "import folder to site" | `hosting.storage.import_folder` | Re-upload all files |
| "project hosting status" / "host sell scale ladder" | `hosting.project.status` — audits: `include_primary_manifest=true` + `quota_source=neurocache` (one step, not status+`hosting.bucket.files.list`) | Multiple REST calls / parallel status storm |
| showcase / many-PID hosting audit | Cap **4** concurrent `hosting.project.status`; prefer manifest embed | 9× parallel 7s cold status |
| `hosting.bucket.grep` in one sync read | Max **2** grep steps — coalesce params or use `prefix` | `hosting_batch_grep_cap_exceeded` |
| `hosting.git.read_file` | Alias → `hosting.workspace.file.get` (same as `hosting.git.file.get`) | Hallucinated action id |
| "what's next after publish" | `hosting.project.status` → `next_actions[0]` | Guessing module URLs |
| "upgrade hosting quota" | PTC `hosting-upgrade` · Compass `hosting-upgrade` / `choose-billing-plane` · `buffs.get_effective_limits` · quota triage via `hosting.project.status` | `hosting.release.promote` (wrong plane — needs `release_uuid`, not tier limits) |
| "git journal" / "push to dev" / "hosting git" / second bucket | prompt **`agentstack_hosting_git_journal`** · `hosting.git.init` → push `dev`/`main` → poll `hosting.site.build_status` | SSH-only bucket setup; `hosting.deploy_files` for full SPA dist |
| "patch notes" / "changelog" / "what changed in the game" | Public **`/s/{pid}/{bucket}/changelog.json`** after build; MCP **`hosting.git.log`** for deep history | `discovery.changelog` (platform MCP wire only) |
| "link commit to work graph task" | Commit trailer `AgentStack-Task: <node_id>` from `agents.work_next`; read `task_ids` on `hosting.git.log` | A second task table or DNA copy of the log |
| `service_cap_denied` on hosting | `apikeys.create` preset `user_full` or Device Code `--scope-preset=full` | Retry without widening caps |
| `batch_semantic_anchor_required` | `mcp-execute.mjs --execution-intent direct` or `preflight.check` before `hosting.site.build` / `hosting.git.init` | Same execute without anchor |
| `submodule_link_missing` | `hosting.git.init` project 1 `sdk` + `shared-ui`; fix `.gitmodules` — worker symlinks `vendor/` | `import_tree` full SDK per app |
| `module_not_resolved` prod only / dev green | Recipe **`mcp_hosting_build_fail_triage_v1`** · `hosting.workspace.files.list` **`prefix=src`** · journal vs stale `*-main` tree | Patch live `/s/` or blind `target=prod` |
| `hosting.workspace.files.list` 422 `path` | Use **`prefix=`** (e.g. `src/adapters`) — `path` is legacy, coerced server-side | Repeat list with wrong param name |
| `hosting.workspace.file.put` invalid `git_commit` | `git_commit=true` (default) · alias `git_auto_commit` | Omit commit when journal must update |
| 2–4 puts in one sync execute | Allowed (`HOSTING_SYNC_MULTI_PUT_CAP=4`); not `mcp_sync_heavy_limit` | 5+ puts: split executes or `--split-hosting-puts` on `mcp-execute.mjs` |
| `mcp_sync_heavy_limit` with `hosting.deploy_files` | One deploy_files per sync execute | Do not pair with `context.get` / generation.diff in same batch |
| `journal_write_drift` on journal commit | Workspace changed since last `hosting.workspace.file.put` without journal commit — **re-run** `hosting.workspace.file.put` → `hosting.git.commit` (alias) → push `dev` → poll `hosting.site.build_status` with **`job_id`** | Blind push / skip commit |
| Sync batch **>4** `hosting.workspace.file.put` | Recipe **`mcp_hosting_large_file_patch_v1`** or **`hosting.site.import_archive`** + one build; cap is **4 puts** per sync execute (`hosting_batch_put_cap_exceeded`) | Five+ puts in one `agentstack.execute` without `options.async=true` |
| `revision_conflict` on `hosting.bucket.file.patch` | SDK **`executeHostedFilePatchCas`** (`get` sha → `patch` with `expected_sha256`, retry) | Resending stale sha in a multi-file loop |
| `git_repo_missing` on status vs empty log | Both return **`journal_initialized: false`** + `next_actions` → `hosting.git.init` | Treating `hosting.git.log` ok as healthy journal |

Prompt **`agentstack_mcp_execute_hygiene`** · recipe **`mcp_operator_execute_hygiene_v1`** (describe / claim / batch guardrails).

## ArcaneStack proof (pid 1438)

- Journal: `CardGame/PLATFORM_GIT.md` · bucket `arcanestack-prod` · preview `--dev`.
- Post-heal: `showcase.arcanestack.ensure_rules` (not every UI push).
- DR bake: `sync_arcanestack_dist.py` only when `ARCANESTACK_PUBLISH_VIA_JOURNAL` is off.

## Which plane (promote / push / branches)

| Words | Plane | Action |
|-------|--------|--------|
| push, dev, extra branches, hosting git | Hosting git | Remote **`agentstack`**: `https://agentstack.tech/api/git/{project_id}/{bucket}.git`. Default push is **`dev`** (preview `/s/{pid}/{bucket}--dev/`). Do not delete `dev` or `main`. Prune only merged feature branches. |
| promote the site / go live | Hosting git | `git push agentstack HEAD:main` or `hosting.git.promote_branch` with **`bucket_id`** (not `bucket`), `ref=dev`, `target=prod`. |
| promote DNA, config, fleet, bus handle | 8DNA | `generation.fork` → write with **`params.env_uuid`** → `diff_vs_prod` → `gates` → `generation.promote`. One action per sync execute. Skip a sandbox whose diff rewinds `showcase.health`. |
| push platform core / shared | VPS deploy | Those folders often have **no** git remote. Empty `origin` means do not `git push origin`. `agentstack-frontend` tracks `agentstack` / `dev`. |

The AgentStack workspace is several git roots. Run git in the package that owns the files.

## Git journal (per bucket)

1. **`context.project_id`** on every MCP execute (tenant bucket ≠ default OAuth project 1 unless intentional).
2. `hosting.workspace.init` or `hosting.site.quick_start` → **`hosting.git.init`** (`bucket_name`, not `bucket`).
3. Clone/push: `https://agentstack.tech/api/git/{project_id}/{bucket}.git` — Basic auth password = PAT; read needs project read, push needs project write.
4. **`git push agentstack HEAD:dev`** → preview build enqueued → **`hosting.site.build_status`** until `completed` → `/s/{pid}/{bucket}--dev/`.
5. **`git push agentstack HEAD:main`** or `hosting.git.promote_branch` `ref=dev` `target=prod` → `/s/{pid}/{bucket}/`.
6. Vite: `site.build.yaml` must use **`npx vite build --base ./`** for subpath hosting gates.
7. Docs: `docs/golden-paths/HOSTING_GOLDEN_PATHS.md` · `docs/sdk/HOSTED_WORKSPACE_INTEGRATOR.md` · `discovery.describe` on `hosting.git.*` exposes `HOSTING_GIT_JOURNAL_FLOW`, `HOSTING_BATCH_SEMANTIC_ANCHOR`, `HOSTING_SUBMODULE_LINK_MISSING`.
8. Headless build enqueue: `node provided_plugins/cursor-plugin/scripts/mcp-execute.mjs --project-id <pid> --execution-intent direct hosting.site.build …`; poll `build_status` in a **separate** execute.
9. **Patch → commit → build (journal `git_dirty`):** after `hosting.workspace.file.put` / patch with deferred journal paths, run **`hosting.git.commit`** on porcelain paths (or a dedicated put execute with batch-finalize), then **`hosting.site.build`** in the **next** sync execute — never pair puts and build in one batch (`hosting_batch_build_saga_order`). Recovery ladder is on `hosting.site.build` wire when porcelain is dirty.

## Guidance (headless)

```ts
import { GuidanceClient } from '@agentstack/sdk/guidance';
// const client = new GuidanceClient(sdk);
// await client.compile({ playbookId: 'host-static-site', projectId });
```

## Rules

- **Project scope:** there is **no** MCP action `context.set`. Pass `"project_id": <pid>` on each step (`hosting.project.status`, `hosting.bucket.file.patch`, `projects.get_data`, …). After `auth.get_profile`, when `mutation_allowed` or `session_ready` is true, do **not** loop `auth.switch_project` unless a step returns cross-project denial.
- **Ladder first:** recipe `mcp_site_growth_v1` → read `hosting.project.status` → follow `next_actions[0]` and `hosting_plane_chooser` (visitor auth, gzip, bucket_id omission rules).
- **No `releases` MCP domain** — publish = `hosting.deploy_files` / `hosting.site.quick_start`; history/rollback = `hosting.release.list` / `hosting.release.promote` (aliases: `hosting.publish`, `releases.list`).
- **Control panel:** `/dev/projects/{id}/storage/sites` (or `/user/...` for user shell) — not legacy `/hosting`.
- **Canonical URL:** `https://agentstack.tech/s/{project_id}/{bucket_name}/` (`public_path` = `/s/{project_id}/{bucket_name}/`) — same as `hosting.project.status` → `sites.primary_public_url`. After publish or git promote, poll **`hosting.site.edge_health`** until `edge_ready=true` (and `live_url_ready` when present). `edge_ready` alone does not prove ESM/WASM MIME — probe the `.mjs` URL when modules fail (`HOSTING_ESM_MIME_EDGE` on `discovery.describe`).
- **Game ship (AI Builder off):** code on the hosting journal, `hosting.site.build` `target=dev`, then `hosting.git.promote_branch` `ref=dev` `target=prod`. Do not call `ai_builder.*` to compile or publish. Static HTML with no build → `hosting.site.quick_start` only when `hosting.project.status` has no site.
- **Quota triage:** `hosting.project.status` → `quota.artifact_bytes_used_gate` vs limit; then `hosting.quota.breakdown` (alias `hosting.bucket.usage`); if over limit → `hosting.gc.orphans` dry_run → `hosting.quota.recount` dry_run. Never bulk_delete `assets/` manually — use `hosting.site.prune` when available.
- **Deploy honesty:** if `publish_failed` or `success: false`, read `live_changed` and `next_action`; do not treat step as ✅.
- Site bytes count toward the owner storage pool — `storage.get_quota` + hosting gate fields on storage hub summary.
- Do not embed secrets in published static assets.
- Public funnel: `/host-site` → auth → `?drawer=publish&deploy=1`.
- **Project plane:** `hosting.project.status` returns ladder + ranked `next_actions` (post-login SoT).

## References

- Live catalog: `GET https://agentstack.tech/mcp/actions` or `/agentstack-capability-matrix`.
- Gene: `core.commerce.assets.presets.gen1` (related assets); hosting actions under `hosting.*`.

<!-- sync-hosting-skill-from-atoms -->
## Git journal ship ladder (atoms SoT)

```text
hosting.project.status → hosting.workspace.init profile=node_vite (avoid seed_from_live when live is dist-only) → hosting.workspace.file.put or hosting.bucket.file.patch patch_plane=workspace → hosting.git.init (bucket_name) → local git push agentstack HEAD:dev (remote agentstack, not origin/main) → poll hosting.site.build_status → open /s/{project_id}/{bucket_name}--dev/ → hosting.git.promote_branch ref=dev target=prod → live /s/{project_id}/{bucket_name}/. Not generation.promote, ai_builder.publish, or hosting.release.promote.
```

### Git vs generation vs platform deploy

Three planes — do not mix. (1) Hosting git: remote name agentstack, URL https://agentstack.tech/api/git/{project_id}/{bucket}.git. Default push is branch dev (preview /s/{pid}/{bucket}--dev/). Live site is branch main, or hosting.git.promote_branch with bucket_id (not bucket), ref=dev, target=prod. Do not delete branches dev or main. (2) generation.promote moves 8DNA only (config, fleet, knowledge) — not site bytes. Pass env_uuid on the write params. Skip a sandbox whose diff rewinds showcase.health. One of fork, diff_vs_prod, gates, promote per sync execute. (3) Platform checkouts agentstack-core and shared often have no git remote — they ship by VPS deploy. Empty origin means do not git push origin. agentstack-frontend tracks agentstack/dev. 'push to dev' is plane 1, not generation.promote and not target=prod.
