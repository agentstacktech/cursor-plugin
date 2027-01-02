#!/usr/bin/env node
/**
 * Operator MCP CLI — presets + multi-step without deploy/logs/*.json files.
 *
 * Examples:
 *   node mcp-op.mjs intake
 *   node mcp-op.mjs intake --write-artifact
 *   node mcp-op.mjs work-next
 *   node mcp-op.mjs backlog
 *   node mcp-op.mjs ack conversation_id=agentbus:cursor-ops message_id=abc handle=cursor-deploy
 *   node mcp-op.mjs reply reply_target=cursor-ops --text-file ./note.txt
 *   node mcp-op.mjs notify telegram --text-file ./deploy-report.md idempotency_key=deploy-20261204
 *   node mcp-op.mjs notify cursor-ops --text-file ./wave-summary.md
 *   node mcp-op.mjs exec agents.plan_get detail=compact
 *   node mcp-op.mjs run hosting.git.status bucket_id=S_xxx project_id=897583
 *   node mcp-op.mjs multi --step agents.plan_get detail=compact --step agents.work_next detail=compact
 *   node mcp-op.mjs run --full agents.work_next detail=compact
 */
import {
  runPhasedIntake,
  phaseLog,
  setIntakeStdoutMirror,
} from './lib/mcpIntakePhased.mjs';
import { applyMcpIntakePreset } from './lib/mcpOpPresets.mjs';
import {
  emitOpResult,
  runReadBatch,
  runSequentialBatch,
  runSingleBatch,
  singleActionBatch,
} from './lib/mcpOpBatch.mjs';
import { workNextOperatorHints } from './lib/mcpWorkNextOperatorHints.mjs';
import { pollMcpJobUntilTerminal } from './lib/mcpJobWait.mjs';
import {
  executeRawFailedWithPlanRevisionConflict,
  extractPlanPatchRevisionAfter,
  runPlanPatchBatchWithCasRetry,
} from './lib/mcpWgCasRetry.mjs';
import {
  safeCycleBatch,
  tenantCycleParamsFromTail,
  tenantSnapshotBatch,
} from './lib/mcpSafeCyclePresets.mjs';
import { preflightBatch, sessionSetupBatch } from './lib/mcpSessionPresets.mjs';
import { readBootstrapBatch } from './lib/mcpReadBootstrap.mjs';
import { hostingJournalBatch, hostingStatusBatch } from './lib/mcpHostingPresets.mjs';
import { stepsFromFailedEnvelope } from './lib/mcpBatchResume.mjs';
import { runRepairPlan } from './lib/mcpRepairPlan.mjs';
import { readFile } from 'node:fs/promises';
import { operatorBatchOptions, stepFromCliTokens } from './lib/mcpOpPresets.mjs';
import { busActionParamsFromTail, resolveBusText, peelBusTextFlags } from './lib/mcpBusCli.mjs';
import {
  planClaimDataFromStep,
  planClaimReceiptOk,
  reconcileClaimReceiptPersist,
} from './lib/mcpClaimPersistGate.mjs';
import { isPostgresMutationPausedEnvelope } from './lib/mcpExecuteStepRetry.mjs';
import { normalizeSingleExecuteEnvelope } from './lib/mcpNormalizeWire.mjs';
import {
  buildNotifyStep,
  normalizeNotifyChannel,
} from './lib/mcpBusNotify.mjs';
import { paramsFromTail } from './lib/mcpOpParams.mjs';
import { runAckIntakeFromArtifact } from './lib/mcpBusAckIntake.mjs';
import {
  shouldWarmOperatorProjectVisibility,
  warmOperatorProjectVisibility,
} from './lib/mcpOperatorProjectWarm.mjs';
import { busNotifyTimeoutMs } from './lib/mcpOpTimeout.mjs';
import { emitOpProgress, opProgressLogPath } from './lib/mcpOpProgress.mjs';
import { planRevisionFromExecute } from './lib/mcpOpStepData.mjs';
import {
  planClaimParamsFromTail,
  planPatchParamsFromTail,
  planOperatorCloseParamsFromTail,
  planOperatorCloseManyParamsFromTail,
  chunkNodeIdsForOperatorClose,
  buildOperatorCloseOpsForIds,
  parseNodeIdsParam,
  PLAN_PATCH_MAX_OPS,
} from './lib/mcpWorkGraphCli.mjs';
import {
  wgSetStatusParamsFromTail,
  wgUnblockParamsFromTail,
} from './lib/mcpWgBulkCli.mjs';
import {
  reportResolveManyStepsFromTail,
  reportResolveParamsFromTail,
  reportResolveBatch,
  reportResolveOpsBatch,
  reportLinkParamsFromTail,
  reportLinkBatch,
  reconcileResolvedWgBatch,
  reconcileWgCandidateNodeIds,
} from './lib/mcpDiagnosticsCli.mjs';
import {
  attachOperatorWorkNextAgentId,
  ensureClaimAgentId,
  ensureIfMatchRevision,
  runOperatorParentRollup,
} from './lib/mcpWgRun.mjs';
import {
  compactWorkNextParams,
  workNextParamsFromOperatorTail,
  workNextWithEligibilityParams,
  wgLoopBatch,
  wgPlanBodyBatch,
  wgPlanSubtreeSliceBatch,
  wgPlanRevisionBatch,
  revisionOnlyPlanGetParams,
  wgCleanupPreviewBatch,
  wgCleanupApplyBatch,
  wgClaimBatch,
  wgPlanPatchBatch,
  wgPlanPatchOpsChunksBatch,
} from './lib/mcpWgPresets.mjs';
import { stepResultData } from './lib/mcpCompactSummary.mjs';

/** Coalesced plan_get+plan_patch unless caller pins if_match_revision (replay scripts). */
function resolvePlanPatchBatch(projectId, patchParams, goal) {
  if (patchParams.if_match_revision !== undefined && patchParams.if_match_revision !== null) {
    return singleActionBatch('agents.plan_patch', patchParams, projectId, goal);
  }
  return wgPlanPatchBatch(projectId, patchParams, { goal });
}

import { parseMcpOpArgv } from './lib/mcpOpArgv.mjs';
import { printIntakeResult } from './lib/mcpOpIntakeEmit.mjs';

function usage() {
  console.error(`Usage: node mcp-op.mjs <command> [options] [key=value ...]

Commands:
  intake [fast|full|shed]  Phase 0 poll (presets collapse legacy INTAKE_* env)
  work-next           agents.work_next rank_only compact (tail: detail=full | include_execution_eligibility=true for claim prep)
  backlog             diagnostics.reports.backlog_summary
  plan                agents.plan_get (default compact; pass detail= body node_id= …)
  wg-loop|work-loop   plan_get → work_next sequential (mcp_work_loop_v1 read spine)
  wg-revision         plan_get detail=summary (revision only, fast)
  graph-health        agents.graph_health_meta (lite loop tick — not full graph_health scan)
  wg-cleanup-preview  agents.plan_cleanup_preview (leaf_limit=16 default)
  wg-cleanup-apply    agents.plan_cleanup_apply (dry_run=true default; dry_run=false + revision for apply)
  wg-claim|claim      plan_claim (+ auto if_match_revision prefetch)
  wg-patch|patch      plan_patch (--ops-file | --ops JSON + if_match_revision)
  wg-set-status       bulk status (status=pending node_ids=a,b or --ids-file)
  wg-unblock          all status=blocked → pending (+ gate_evidence=)
  wg-operator-close       operator_complete (node_id= evidence= [from_status=] [heal_stuck=true])
  wg-operator-close-many  same ops for many leaves (node_ids=a,b evidence= [from_status=ready])
  wg-operator-parent-rollup  close children + parent; archive+retry on has_children (prod)
  report-resolve      preflight.check(action=report_update) → diagnostics.report_update (report_id= summary=)
  report-resolve-many report_ids= or --report-ids-file + summary= (preflight → batch report_update; one MCP round trip)
  report-link           preflight.check(action=report_link_wg) → diagnostics.report_link_wg (report_id= plan_task_id=|node_id=)
  wg-body             plan_get detail=body node_id=… max_depth=0
  wg-slice            plan_get detail=compact node_id=… max_depth=1 spill_hydrate_cap=0 (fast subtree status)
  plan-execute        agents.plan_execute (plan_execute_mode)
  repair-plan         propose+apply (mode=repair_plan|decompose_node|…) node_id=…
  profile             auth.get_profile
  preflight           preflight.check
  session-setup       auth.get_profile → preflight.check
  read-bootstrap      agentstack.read recipe mcp_read_bootstrap
  job-wait            job_id=… poll discovery.job_status
  tenant-diff|gates|promote|safe-cycle|tenant-snapshot  generation supply
  describe            discovery.describe action=… (alias discovery.get_action)
  report-prefill      diagnostics.report from packet hints
  ingest-orphans      diagnostics.reports.ingest_orphans
  reconcile-projection  diagnostics.reports.reconcile_projections (target=open_manifest|… dry_run default)
  reconcile-resolved-wg  reconcile_projections target=resolved_wg_leaves (dry_run default)
  report-plane-dod       report hygiene (4 steps, sequential HTTP — per-step timeouts)
  report-wg-sweep        reconcile WG absent leaves dry_run → waived operator close (dry_run default; dry_run=false apply)
  run diagnostics.report_list status=open (CLI maps include_status= → status= before POST)
  hosting-status|hosting-journal  hosting git journal
  switch-project      auth.switch_project (apply_bearer only)
  batch-resume        --file envelope.json replay from failed_step_index
  run|exec <action>   Universal MCP action (key=value, --params @file.json)
  reply|ask           bots.bus.reply / bots.bus.ask (--text / --text-file + k=v)
  notify <channel>    telegram|cursor-ops|cursor-deploy — one-shot report (--text-file)
  multi               Multiple --step action k=v ...
  ack                 bots.bus.ack (conversation_id, message_id|message_ids=a,b, handle)
  ack-intake          bots.bus.ack all inbox ack_targets from intake artifact (batched message_ids)

Options:
  --project-id=N      context.project_id (default 1)
  --full              Full JSON envelope (default: compact summary)
  --write-artifact    intake only: write docs/_generated/bus_intake_latest.json
  --skip-inbox        intake only: skip bots.bus.inbox_operator_intake (faster)
  --tail-phased       intake only: plan → reports → wg as 3 HTTP calls (pool-degraded)
  --tail-reports-only intake only: backlog_summary (no plan_get/work_next — use when WG gated)
  --break-lock        intake only: remove stale single-flight lock if expired
  --manifest-only     intake only: manifest denorm backlog (orphan probe; not full WG audit SoT)
  --ingest-probe      intake only: dry_run ingest_orphans after reports (batch_stash flow check)
  --skip-backlog-summary intake only: omit backlog_summary (orphan panel via work_next expand)
  --through=gates|diff|promote  safe-cycle stop point
  --promote           safe-cycle: allow promote step (G0 gate reminder on stderr)
  --file=PATH         batch-resume: full JSON envelope
  --out=PATH          intake artifact path
  --help`);
}

function parseArgv(argv) {
  const steps = [];
  const base = parseMcpOpArgv(argv, {
    onStepChunk: (chunk) => {
      const st = stepFromCliTokens(chunk);
      if (st) steps.push(st);
    },
  });
  if (base.help) return base;
  return { ...base, steps };
}

async function runIntake(pid, {
  full,
  writeArtifact,
  out,
  skipInboxCli,
  tailPhasedCli,
  tailReportsOnlyCli,
  breakLockCli,
  manifestOnlyCli,
  skipBacklogSummaryCli,
  ingestProbeCli,
  intakePreset,
}) {
  setIntakeStdoutMirror(true);
  phaseLog(`intake: cli invoked (progress file: ${opProgressLogPath()})`);
  if (intakePreset) {
    applyMcpIntakePreset(intakePreset);
    phaseLog(`intake: preset=${intakePreset}`);
  }
  if (skipInboxCli) {
    process.env.AGENTSTACK_MCP_INTAKE_SKIP_INBOX = '1';
  }
  if (tailPhasedCli) {
    process.env.AGENTSTACK_MCP_INTAKE_TAIL_PHASED_HTTP = '1';
  }
  if (tailReportsOnlyCli) {
    process.env.AGENTSTACK_MCP_INTAKE_TAIL_REPORTS_ONLY = '1';
  }
  if (manifestOnlyCli) {
    process.env.AGENTSTACK_MCP_INTAKE_MANIFEST_ONLY = '1';
  }
  if (skipBacklogSummaryCli) {
    process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = '1';
  }
  if (ingestProbeCli) {
    process.env.AGENTSTACK_MCP_INTAKE_INGEST_PROBE = '1';
  }
  const result = await runPhasedIntake(pid, {
    full,
    writeArtifact,
    out,
    breakLock: breakLockCli,
  });
  printIntakeResult(result, { full });
}

function opBootLog(line) {
  emitOpProgress(line);
}

async function main() {
  opBootLog(`[mcp-op] pid=${process.pid}`);
  const parsed = parseArgv(process.argv.slice(2));
  if (parsed.help || !parsed.command) {
    usage();
    process.exit(parsed.help ? 0 : 2);
  }
  const {
    projectId,
    full,
    writeArtifact,
    skipInboxCli,
    tailPhasedCli,
    tailReportsOnlyCli,
    breakLockCli,
    manifestOnlyCli,
    skipBacklogSummaryCli,
    ingestProbeCli,
    throughSafeCycle,
    allowPromote,
    resumeFile,
    out,
    command,
    tail,
    steps,
  } = parsed;

  let batch;
  switch (command) {
    case 'intake': {
      const presetRaw = String(tail[0] || '').trim().toLowerCase();
      const intakePreset = ['fast', 'full', 'shed'].includes(presetRaw)
        ? presetRaw
        : undefined;
      await runIntake(projectId, {
        full,
        writeArtifact,
        out,
        skipInboxCli,
        tailPhasedCli,
        tailReportsOnlyCli,
        breakLockCli,
        manifestOnlyCli,
        skipBacklogSummaryCli,
        ingestProbeCli,
        intakePreset,
      });
      return;
    }
    case 'work-next': {
      const wnExtra = paramsFromTail(projectId, tail);
      const wnParams = workNextParamsFromOperatorTail(projectId, wnExtra);
      await attachOperatorWorkNextAgentId(projectId, wnParams, 'mcp-op work-next');
      batch = singleActionBatch(
        'agents.work_next',
        wnParams,
        projectId,
        'mcp-op work-next',
      );
      break;
    }
    case 'backlog':
      batch = singleActionBatch(
        'diagnostics.reports.backlog_summary',
        {},
        projectId,
        'mcp-op backlog',
      );
      break;
    case 'plan': {
      const planParams = paramsFromTail(projectId, tail);
      if (planParams.detail === undefined && planParams.projection === undefined) {
        Object.assign(planParams, revisionOnlyPlanGetParams(projectId, planParams));
      } else {
        if (planParams.projection === undefined) {
          planParams.projection = 'meta';
        }
        if (planParams.detail === undefined) {
          planParams.detail = 'summary';
        }
        if (planParams.limit === undefined) {
          planParams.limit = 0;
        }
      }
      batch = singleActionBatch(
        'agents.plan_get',
        planParams,
        projectId,
        'mcp-op plan',
      );
      break;
    }
    case 'wg-loop':
    case 'work-loop': {
      const loopExtra = paramsFromTail(projectId, tail);
      await attachOperatorWorkNextAgentId(projectId, loopExtra, 'mcp-op wg-loop');
      const loopBatch = wgLoopBatch(projectId, { work_next: loopExtra });
      phaseLog('wg-loop: coalesced plan_get → work_next (one MCP batch, shared prefetch)');
      const { raw: loopRaw, compact: loopCompact } = await runSingleBatch(loopBatch, {
        full,
      });
      emitOpResult(loopCompact, {
        prefetch_revision: planRevisionFromExecute(loopRaw),
      });
      return;
    }
    case 'wg-revision': {
      batch = wgPlanRevisionBatch(projectId);
      break;
    }
    case 'graph-health':
    case 'graph-health-lite': {
      const ghParams = paramsFromTail(projectId, tail);
      batch = singleActionBatch(
        'agents.graph_health_meta',
        ghParams,
        projectId,
        'mcp-op graph-health',
      );
      break;
    }
    case 'wg-cleanup-preview':
    case 'cleanup-preview': {
      const cp = paramsFromTail(projectId, tail);
      batch = wgCleanupPreviewBatch(projectId, cp);
      break;
    }
    case 'wg-cleanup-apply':
    case 'cleanup-apply': {
      const ca = paramsFromTail(projectId, tail);
      if (ca.dry_run === 'false' || ca.dry_run === false) {
        ca.dry_run = false;
      } else {
        ca.dry_run = true;
      }
      batch = wgCleanupApplyBatch(projectId, ca);
      break;
    }
    case 'wg-claim':
    case 'claim': {
      const claimParams = planClaimParamsFromTail(projectId, tail);
      if (!claimParams.node_ids?.length) {
        console.error('wg-claim requires node_ids=id or node_ids=id1,id2');
        process.exit(2);
      }
      try {
        await ensureClaimAgentId(projectId, claimParams, 'wg-claim');
      } catch (err) {
        if (err?.code === 'EAGENT') {
          console.error('Could not resolve fleet agent_id — pass agent_id= or create a live fleet agent');
          process.exit(2);
        }
        throw err;
      }
      const buildClaimBatchFor = (params) => () =>
        params.if_match_revision !== undefined && params.if_match_revision !== null
          ? singleActionBatch(
              'agents.plan_claim',
              { ...params, project_id: projectId },
              projectId,
              'mcp-op wg-claim',
            )
          : wgClaimBatch(projectId, params);
      const multiClaim = claimParams.node_ids.length > 1;
      const runClaim = (params, label = 'wg-claim', claimRetryOpts = {}) =>
        runPlanPatchBatchWithCasRetry(buildClaimBatchFor(params), runSingleBatch, {
          full,
          phaseLog,
          label,
          maxAttempts: multiClaim ? 4 : 10,
          retryDelayMs: multiClaim ? 1500 : 2500,
          sliceBusyMaxAttempts: multiClaim ? 1 : 5,
          postgresBackoffMs: multiClaim ? 2500 : 3500,
          ...claimRetryOpts,
        });
      const claimStep = (claimResult) =>
        claimResult.raw?.steps?.find((s) => s.id === 'claim') ??
        claimResult.compact?.steps?.find((s) => s.id === 'claim');
      const claimStepOk = (claimResult) => {
        const step = claimStep(claimResult);
        if (claimResult.compact?.ok === false || step?.ok === false) return false;
        return planClaimReceiptOk(planClaimDataFromStep(step));
      };
      const claimIdsFromResult = (claimResult) => {
        const step = claimStep(claimResult);
        const data = reconcileClaimReceiptPersist(planClaimDataFromStep(step));
        const claimed = data?.claimed;
        return Array.isArray(claimed) ? claimed : [];
      };
      if (claimParams.node_ids.length > 1) {
        const batchResult = await runClaim(claimParams, 'wg-claim batch');
        if (claimStepOk(batchResult)) {
          emitOpResult(batchResult.compact, workNextOperatorHints(batchResult.compact));
          return;
        }
        phaseLog(
          'wg-claim: batch failed (terminal/capability/already_claimed) — per-node fallback',
        );
        const claimed = [];
        const skipped = [];
        let pgRecoveryPaused = false;
        const fallbackClaimOpts = {
          maxAttempts: 3,
          retryDelayMs: 1000,
          sliceBusyMaxAttempts: 1,
          postgresBackoffMs: 2500,
        };
        for (const nid of claimParams.node_ids) {
          if (pgRecoveryPaused) {
            skipped.push({ node_id: nid, error_code: 'db_unavailable' });
            continue;
          }
          const single = {
            ...claimParams,
            node_ids: [nid],
            if_match_revision: undefined,
          };
          const one = await runPlanPatchBatchWithCasRetry(
            buildClaimBatchFor(single),
            runSingleBatch,
            { ...fallbackClaimOpts, label: `wg-claim ${nid}` },
          );
          if (
            !claimStepOk(one) &&
            isPostgresMutationPausedEnvelope(
              normalizeSingleExecuteEnvelope(one.raw ?? one.compact ?? {}),
            )
          ) {
            pgRecoveryPaused = true;
            phaseLog('wg-claim: Postgres recovery paused mutations — skip remaining node_ids');
          }
          if (claimStepOk(one)) {
            claimed.push(...claimIdsFromResult(one));
          } else {
            const step = claimStep(one);
            skipped.push({
              node_id: nid,
              error_code:
                step?.error_code ??
                (typeof step?.error === 'string' ? step.error : step?.error?.code) ??
                one.compact?.error_code,
            });
          }
        }
        const uniqClaimed = [...new Set(claimed)];
        emitOpResult(
          {
            ok: uniqClaimed.length > 0,
            partial_success: uniqClaimed.length > 0 && skipped.length > 0,
            claimed: uniqClaimed,
            skipped,
          },
          workNextOperatorHints({ ok: uniqClaimed.length > 0 }),
        );
        if (!uniqClaimed.length) process.exitCode = 1;
        return;
      }
      const claimResult = await runClaim(claimParams);
      if (!claimStepOk(claimResult)) {
        process.exitCode = 1;
      }
      emitOpResult(claimResult.compact, workNextOperatorHints(claimResult.compact));
      return;
    }
    case 'wg-operator-close': {
      const prefetchStatus = true;
      try {
        const patchResult = await runPlanPatchBatchWithCasRetry(
          async (retryCtx = {}) => {
            const closeParams = await planOperatorCloseParamsFromTail(projectId, tail, {
              prefetchStatus,
            });
            if (retryCtx.forcedIfMatchRevision) {
              closeParams.if_match_revision = retryCtx.forcedIfMatchRevision;
            } else {
              delete closeParams.if_match_revision;
              await ensureIfMatchRevision(projectId, closeParams, 'mcp-op wg-operator-close');
            }
            return resolvePlanPatchBatch(projectId, closeParams, 'mcp-op wg-operator-close');
          },
          runSingleBatch,
          {
            full,
            phaseLog,
            label: 'wg-operator-close',
            maxAttempts: 12,
            retryDelayMs: 3000,
          },
        );
        emitOpResult(patchResult.compact);
        return;
      } catch (err) {
        if (err?.code === 'EARGS') {
          console.error(
            'wg-operator-close requires node_id=<id> evidence=<gate note> [from_status=ready|verifying|…]',
          );
          process.exit(2);
        }
        throw err;
      }
    }
    case 'wg-operator-close-many': {
      try {
        const patchResult = await runPlanPatchBatchWithCasRetry(
          async () => {
            const closeParams = await planOperatorCloseManyParamsFromTail(projectId, tail);
            await ensureIfMatchRevision(projectId, closeParams, 'mcp-op wg-operator-close-many');
            const { ops, ...rest } = closeParams;
            if (Array.isArray(ops) && ops.length <= PLAN_PATCH_MAX_OPS) {
              return resolvePlanPatchBatch(projectId, closeParams, 'mcp-op wg-operator-close-many');
            }
            const ids = parseNodeIdsParam(rest);
            const evidence =
              rest.evidence ?? rest.completion_note ?? rest.gate_evidence ?? '';
            const fromStatus = rest.from_status ?? rest.status ?? 'ready';
            const chunks = chunkNodeIdsForOperatorClose(ids).map((idChunk) =>
              buildOperatorCloseOpsForIds(idChunk, evidence, { fromStatus }),
            );
            return wgPlanPatchOpsChunksBatch(projectId, chunks, {
              operator_trace: 'mcp-op wg-operator-close-many',
              ifMatchRevision: closeParams.if_match_revision,
            });
          },
          runSingleBatch,
          {
            full,
            phaseLog,
            label: 'wg-operator-close-many',
            maxAttempts: 12,
            retryDelayMs: 3000,
          },
        );
        emitOpResult(patchResult.compact);
        return;
      } catch (err) {
        if (err?.code === 'EARGS') {
          console.error(
            'wg-operator-close-many requires node_ids=a,b,… evidence=<gate note> [from_status=ready]',
          );
          process.exit(2);
        }
        throw err;
      }
    }
    case 'wg-operator-parent-rollup': {
      try {
        const patchResult = await runOperatorParentRollup(projectId, tail, {
          runSingleBatch,
          runPlanPatchBatchWithCasRetry,
          resolvePlanPatchBatch,
          full,
          phaseLog,
        });
        emitOpResult(patchResult.compact, { rollup: true });
        return;
      } catch (err) {
        if (err?.code === 'EARGS') {
          console.error('wg-operator-parent-rollup requires node_id=<parent> evidence=<note>');
          process.exit(2);
        }
        throw err;
      }
    }
    case 'wg-set-status': {
      try {
        const patchResult = await runPlanPatchBatchWithCasRetry(
          async (retryCtx = {}) => {
            const patchParams = await wgSetStatusParamsFromTail(projectId, tail);
            if (retryCtx.forcedIfMatchRevision) {
              patchParams.if_match_revision = retryCtx.forcedIfMatchRevision;
            } else {
              await ensureIfMatchRevision(projectId, patchParams, 'mcp-op wg-set-status');
            }
            return resolvePlanPatchBatch(projectId, patchParams, 'mcp-op wg-set-status');
          },
          runSingleBatch,
          { full, phaseLog, label: 'wg-set-status', maxAttempts: 8, retryDelayMs: 1500 },
        );
        emitOpResult(patchResult.compact);
        return;
      } catch (err) {
        if (err?.code === 'EARGS') {
          console.error(err.message);
          process.exit(2);
        }
        throw err;
      }
    }
    case 'wg-unblock': {
      let patchParams;
      try {
        patchParams = await wgUnblockParamsFromTail(projectId, tail);
      } catch (err) {
        if (err?.code === 'EEMPTY') {
          console.error(err.message);
          emitOpResult({ ok: true, unblocked: 0, note: err.message });
          return;
        }
        throw err;
      }
      batch = resolvePlanPatchBatch(projectId, patchParams, 'mcp-op wg-unblock');
      const { compact, raw } = await runSingleBatch(batch, { full });
      emitOpResult(compact, {
        unblocked_count: patchParams._unblocked_count,
        unblocked_ids: patchParams._unblocked_ids,
      });
      if (raw?.steps?.[0]?.status === 'failed') process.exitCode = 1;
      return;
    }
    case 'report-link': {
      let linkParams;
      try {
        linkParams = reportLinkParamsFromTail(projectId, tail);
      } catch (err) {
        if (err?.code === 'EARGS') {
          console.error(err.message);
          process.exit(2);
        }
        throw err;
      }
      const skipPf = String(process.env.AGENTSTACK_MCP_SKIP_REPORT_LINK_PREFLIGHT || '') === '1';
      batch = {
        ...reportLinkBatch(projectId, linkParams, { skipPreflight: skipPf }),
        options: operatorBatchOptions('mcp-op report-link'),
      };
      break;
    }
    case 'report-resolve': {
      let params;
      try {
        params = await reportResolveParamsFromTail(projectId, tail);
      } catch (err) {
        if (err?.code === 'EARGS') {
          console.error(err.message);
          process.exit(2);
        }
        throw err;
      }
      const skipPf = String(process.env.AGENTSTACK_MCP_SKIP_REPORT_LINK_PREFLIGHT || '') === '1';
      batch = {
        ...reportResolveBatch(projectId, params, { skipPreflight: skipPf }),
        options: operatorBatchOptions('mcp-op report-resolve'),
      };
      break;
    }
    case 'report-resolve-many': {
      let steps;
      try {
        steps = await reportResolveManyStepsFromTail(projectId, tail);
      } catch (err) {
        if (err?.code === 'EARGS') {
          console.error(err.message);
          process.exit(2);
        }
        throw err;
      }
      const skipPf = String(process.env.AGENTSTACK_MCP_SKIP_REPORT_LINK_PREFLIGHT || '') === '1';
      const batch = {
        ...reportResolveOpsBatch(projectId, steps, { skipPreflight: skipPf }),
        options: operatorBatchOptions('mcp-op report-resolve-many'),
      };
      const { compact } = await runSingleBatch(batch, { full });
      emitOpResult(compact);
      return;
    }
    case 'wg-patch':
    case 'patch': {
      const patchParams = await planPatchParamsFromTail(projectId, tail);
      if (!patchParams.ops?.length && !patchParams.archive_ids) {
        console.error('wg-patch requires --ops-file path.json or --ops \'[...]\' (or archive_ids=)');
        process.exit(2);
      }
      const { chunkPlanPatchOps, PLAN_PATCH_MAX_OPS } = await import('./lib/mcpWgBulkCli.mjs');
      const opChunks =
        patchParams.ops?.length > PLAN_PATCH_MAX_OPS
          ? chunkPlanPatchOps(patchParams.ops)
          : null;
      if (opChunks && opChunks.length > 1) {
        phaseLog(
          `wg-patch: splitting ${patchParams.ops.length} ops into ${opChunks.length} chunks (max ${PLAN_PATCH_MAX_OPS})`,
        );
        let lastCompact = { ok: true };
        let chunkRevision = patchParams.if_match_revision;
        for (let ci = 0; ci < opChunks.length; ci += 1) {
          const chunkParams = { ...patchParams, ops: opChunks[ci] };
          if (chunkRevision !== undefined && chunkRevision !== null) {
            chunkParams.if_match_revision = chunkRevision;
          }
          const patchResult = await runPlanPatchBatchWithCasRetry(
            async () => {
              delete chunkParams.if_match_revision;
              await ensureIfMatchRevision(
                projectId,
                chunkParams,
                `mcp-op wg-patch chunk ${ci + 1}`,
              );
              return resolvePlanPatchBatch(
                projectId,
                chunkParams,
                `mcp-op wg-patch chunk ${ci + 1}`,
              );
            },
            runSingleBatch,
            { full, phaseLog, label: `mcp-op wg-patch chunk ${ci + 1}/${opChunks.length}` },
          );
          lastCompact = patchResult.compact;
          if (lastCompact?.ok === false) {
            emitOpResult({ ...lastCompact, chunk_index: ci + 1, chunk_count: opChunks.length });
            return;
          }
          const nextRev =
            extractPlanPatchRevisionAfter(patchResult.compact) ??
            extractPlanPatchRevisionAfter(patchResult.raw);
          if (nextRev !== undefined) chunkRevision = nextRev;
        }
        emitOpResult({
          ...lastCompact,
          chunk_count: opChunks.length,
          ops_total: patchParams.ops.length,
        });
        return;
      }
      const patchResult = await runPlanPatchBatchWithCasRetry(
        async (retryCtx = {}) => {
          if (retryCtx.forcedIfMatchRevision) {
            patchParams.if_match_revision = retryCtx.forcedIfMatchRevision;
          } else {
            delete patchParams.if_match_revision;
            await ensureIfMatchRevision(projectId, patchParams, 'mcp-op wg-patch');
          }
          return resolvePlanPatchBatch(projectId, patchParams, 'mcp-op wg-patch');
        },
        runSingleBatch,
        { full, phaseLog, label: 'mcp-op wg-patch', maxAttempts: 12, retryDelayMs: 3000 },
      );
      emitOpResult(patchResult.compact);
      return;
    }
    case 'wg-body': {
      const bodyParams = paramsFromTail(projectId, tail);
      const nodeId = bodyParams.node_id;
      if (!nodeId) {
        console.error('wg-body requires node_id=<plan node id>');
        process.exit(2);
      }
      batch = wgPlanBodyBatch(projectId, nodeId, bodyParams);
      break;
    }
    case 'wg-slice': {
      const sliceParams = paramsFromTail(projectId, tail);
      const sliceNodeId = sliceParams.node_id;
      if (!sliceNodeId) {
        console.error('wg-slice requires node_id=<plan node id>');
        process.exit(2);
      }
      batch = wgPlanSubtreeSliceBatch(projectId, sliceNodeId, sliceParams);
      break;
    }
    case 'profile':
      batch = singleActionBatch('auth.get_profile', {}, projectId, 'mcp-op profile');
      break;
    case 'preflight': {
      const pf = paramsFromTail(projectId, tail);
      if (pf.simulate) {
        pf.simulate_batch_actions = String(pf.simulate)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        delete pf.simulate;
      }
      const pfBatch = preflightBatch(projectId, pf);
      const { compact } = await runSequentialBatch(pfBatch, { full });
      emitOpResult(compact);
      return;
    }
    case 'session-setup': {
      const sb = sessionSetupBatch(projectId);
      const { compact } = await runSequentialBatch(sb, { full });
      emitOpResult(compact);
      return;
    }
    case 'read-bootstrap': {
      const rb = readBootstrapBatch(projectId);
      const { compact } = await runReadBatch(rb, { full });
      emitOpResult(compact);
      return;
    }
    case 'job-wait': {
      const j = paramsFromTail(projectId, tail);
      const jobId = j.job_id || j.jobId;
      if (!jobId) {
        console.error('job-wait requires job_id=');
        process.exit(2);
      }
      const terminal = await pollMcpJobUntilTerminal(String(jobId), { projectId });
      emitOpResult({ ok: terminal.ok !== false, summary: terminal });
      return;
    }
    case 'tenant-diff': {
      const tc = tenantCycleParamsFromTail(projectId, tail);
      batch = singleActionBatch(
        'generation.diff_vs_prod',
        tc,
        projectId,
        'mcp-op tenant-diff',
      );
      break;
    }
    case 'tenant-gates': {
      const tc = tenantCycleParamsFromTail(projectId, tail);
      batch = singleActionBatch('generation.gates', tc, projectId, 'mcp-op tenant-gates');
      break;
    }
    case 'tenant-promote': {
      const tc = tenantCycleParamsFromTail(projectId, tail);
      process.stderr.write(
        '[mcp-op] G0: tenant promote may need Telegram cursor_human_gate_bus poll\n',
      );
      batch = singleActionBatch(
        'generation.promote',
        tc,
        projectId,
        'mcp-op tenant-promote',
      );
      break;
    }
    case 'tenant-snapshot': {
      const tc = tenantCycleParamsFromTail(projectId, tail, { requireEnv: false });
      const snap = tenantSnapshotBatch(projectId, tc);
      const { compact } = await runSingleBatch(snap, { full });
      emitOpResult(compact);
      return;
    }
    case 'safe-cycle': {
      const tc = tenantCycleParamsFromTail(projectId, tail);
      let through = throughSafeCycle;
      if (allowPromote) through = 'promote';
      else if (through === 'promote' && !allowPromote) {
        process.stderr.write(
          '[mcp-op] safe-cycle stops at gates unless --promote (G0 Telegram gate)\n',
        );
        through = 'gates';
      }
      const cycle = safeCycleBatch(projectId, tc, through, 'mcp-op safe-cycle');
      const { compact } = await runSequentialBatch(cycle, {
        full,
        onStep: (step) => phaseLog(`safe-cycle: ${step.action} …`),
      });
      emitOpResult(compact);
      return;
    }
    case 'plan-execute': {
      const pe = paramsFromTail(projectId, tail);
      batch = {
        context: { project_id: projectId },
        options: {
          ...operatorBatchOptions('mcp-op plan-execute'),
          plan_execute_mode: true,
        },
        steps: [
          {
            id: 'pe',
            action: 'agents.plan_execute',
            params: { project_id: projectId, ...pe },
          },
        ],
      };
      break;
    }
    case 'repair-plan': {
      const rp = paramsFromTail(projectId, tail);
      if (!rp.node_id && tail.length) rp.node_id = tail[0];
      const result = await runRepairPlan(projectId, rp);
      if (result?.ok === false) {
        emitOpResult({
          ok: false,
          error_code: result.error_code,
          summary: result,
        });
        return;
      }
      emitOpResult({ ok: true, summary: result });
      return;
    }
    case 'describe': {
      const d = paramsFromTail(projectId, tail);
      const actionId = d.action || d.action_id;
      if (!actionId) {
        console.error('describe requires action=canonical.action.id');
        process.exit(2);
      }
      batch = singleActionBatch(
        'discovery.describe',
        { action: actionId, project_id: projectId },
        projectId,
        'mcp-op describe',
      );
      break;
    }
    case 'report-prefill': {
      const rp = paramsFromTail(projectId, tail);
      batch = singleActionBatch(
        'diagnostics.report',
        rp,
        projectId,
        'mcp-op report-prefill',
      );
      break;
    }
    case 'ingest-orphans': {
      const { ingestOrphansParams } = await import('./lib/mcpOpPresets.mjs');
      const io = { ...ingestOrphansParams(projectId), ...paramsFromTail(projectId, tail) };
      if (io.dry_run === undefined) io.dry_run = true;
      const { stampIntakeMutateSemantic } = await import('./lib/mcpIntakeSemanticAnchor.mjs');
      batch = stampIntakeMutateSemantic(
        singleActionBatch(
          'diagnostics.reports.ingest_orphans',
          io,
          projectId,
          'mcp-op ingest-orphans',
        ),
      );
      break;
    }
    case 'reconcile-projection':
    case 'reconcile-projections': {
      const rp = paramsFromTail(projectId, tail);
      if (!String(rp.target || '').trim()) {
        console.error('reconcile-projection requires target=open_manifest|resolved_wg_leaves|refs_from_links|refs_meta_slice');
        process.exit(2);
      }
      if (rp.dry_run === undefined) rp.dry_run = true;
      const { stampIntakeMutateSemantic } = await import('./lib/mcpIntakeSemanticAnchor.mjs');
      batch = stampIntakeMutateSemantic(
        singleActionBatch(
          'diagnostics.reports.reconcile_projections',
          rp,
          projectId,
          'mcp-op reconcile-projection',
        ),
      );
      break;
    }
    case 'reconcile-resolved-wg': {
      const rr = paramsFromTail(projectId, tail);
      if (rr.dry_run === undefined) rr.dry_run = true;
      rr.target = 'resolved_wg_leaves';
      const { stampIntakeMutateSemantic } = await import('./lib/mcpIntakeSemanticAnchor.mjs');
      batch = stampIntakeMutateSemantic(
        singleActionBatch(
          'diagnostics.reports.reconcile_projections',
          rr,
          projectId,
          'mcp-op reconcile-resolved-wg',
        ),
      );
      break;
    }
    case 'report-wg-sweep': {
      const sw = paramsFromTail(projectId, tail);
      const limit = Math.max(1, Math.min(Number(sw.limit) || 25, 50));
      const apply =
        sw.dry_run === false ||
        sw.dry_run === 'false' ||
        sw.apply === true ||
        sw.apply === 'true';
      const evidence =
        String(sw.evidence || sw.summary || '').trim() ||
        'diagnostics.reports reconcile absent/tombstone WG sweep';
      const preview = reconcileResolvedWgBatch(projectId, { dry_run: true, limit });
      const previewRun = await runSingleBatch(preview, { full: true });
      const previewStep = previewRun.raw?.result?.steps?.find((s) => s.id === 'reconcile_wg')
        || previewRun.raw?.steps?.find((s) => s.id === 'reconcile_wg');
      const ids = reconcileWgCandidateNodeIds(stepResultData(previewStep));
      const count = Number(stepResultData(previewStep)?.count ?? ids.length);
      if (!ids.length) {
        emitOpResult({
          ok: true,
          summary: { kind: 'report_wg_sweep', count: 0, patched: 0, apply },
        });
        return;
      }
      if (!apply) {
        emitOpResult({
          ok: true,
          summary: {
            kind: 'report_wg_sweep',
            count,
            preview_node_ids: ids.slice(0, 12),
            apply: false,
            hint: 'npm run mcp:op -- report-wg-sweep dry_run=false',
          },
        });
        return;
      }
      const fromStatus = sw.from_status ?? sw.status ?? 'pending';
      const chunks = chunkNodeIdsForOperatorClose(ids, PLAN_PATCH_MAX_OPS - 2);
      const opsChunks = chunks.map((chunk) =>
        buildOperatorCloseOpsForIds(chunk, evidence, { fromStatus }),
      );
      phaseLog(`report-wg-sweep: closing ${ids.length} node(s) in ${opsChunks.length} patch chunk(s)`);
      const sweepCasParams = { project_id: projectId };
      await ensureIfMatchRevision(projectId, sweepCasParams, 'mcp-op report-wg-sweep');
      const patchBatch = wgPlanPatchOpsChunksBatch(projectId, opsChunks, {
        operator_trace: 'mcp-op report-wg-sweep',
        ifMatchRevision: sweepCasParams.if_match_revision,
      });
      const patchRun = await runSequentialBatch(patchBatch, {
        full,
        onStep: (s) => phaseLog(`report-wg-sweep: ${s.action} …`),
      });
      const verifyRun = await runSingleBatch(
        reconcileResolvedWgBatch(projectId, { dry_run: true, limit }),
        { full },
      );
      const verifyStep = verifyRun.raw?.result?.steps?.[0] || verifyRun.raw?.steps?.[0];
      const remain = Number(stepResultData(verifyStep)?.count ?? 0);
      emitOpResult({
        ok: patchRun.compact?.ok !== false,
        summary: {
          kind: 'report_wg_sweep',
          closed: ids.length,
          remain,
          chunks: opsChunks.length,
        },
        steps: patchRun.compact?.steps,
      });
      return;
    }
    case 'report-plane-dod':
    case 'reports-dod': {
      const { reportPlaneDodBatch } = await import('./lib/mcpDiagnosticsCli.mjs');
      const dod = paramsFromTail(projectId, tail);
      if (dod.dry_run === undefined) dod.dry_run = true;
      const dodBatch = reportPlaneDodBatch(projectId, dod);
      phaseLog('report-plane-dod: sequential HTTP (per-step budgets — avoids one stalled sync batch)');
      const { compact: dodCompact } = await runSequentialBatch(dodBatch, {
        full,
        onStep: (step) => phaseLog(`report-plane-dod: ${step.id} …`),
      });
      emitOpResult(dodCompact);
      return;
    }
    case 'hosting-status': {
      const hs = hostingStatusBatch(projectId, paramsFromTail(projectId, tail));
      const { compact } = await runSingleBatch(hs, { full });
      emitOpResult(compact);
      return;
    }
    case 'hosting-journal': {
      const hp = paramsFromTail(projectId, tail);
      const hj = hostingJournalBatch(projectId, hp, { promote: hp.promote === true || hp.promote === 'true' });
      const { compact } = await runSequentialBatch(hj, {
        full,
        onStep: (s) => phaseLog(`hosting-journal: ${s.action} …`),
      });
      emitOpResult(compact);
      return;
    }
    case 'switch-project': {
      const sp = paramsFromTail(projectId, tail);
      batch = singleActionBatch(
        'auth.switch_project',
        sp,
        projectId,
        'mcp-op switch-project',
      );
      break;
    }
    case 'batch-resume': {
      const file = resumeFile || tail[0];
      if (!file) {
        console.error('batch-resume requires --file=path.json');
        process.exit(2);
      }
      const envelope = JSON.parse(await readFile(file, 'utf8'));
      const resumeSteps = stepsFromFailedEnvelope(envelope);
      if (!resumeSteps?.length) {
        console.error('batch-resume: no failed_step_index or nothing to resume');
        process.exit(2);
      }
      const resumeBatch = {
        context: envelope.context || { project_id: projectId },
        options: {
          ...(envelope.options || {}),
          ...operatorBatchOptions('mcp-op batch-resume'),
        },
        steps: resumeSteps,
      };
      const { compact } = await runSequentialBatch(resumeBatch, {
        full,
        onStep: (s) => phaseLog(`batch-resume: ${s.action} …`),
      });
      emitOpResult(compact);
      return;
    }
    case 'ack': {
      const params = paramsFromTail(projectId, tail);
      if (shouldWarmOperatorProjectVisibility()) {
        await warmOperatorProjectVisibility(projectId);
      }
      batch = singleActionBatch('bots.bus.ack', params, projectId, 'mcp-op ack');
      break;
    }
    case 'ack-intake': {
      const ackParams = paramsFromTail(projectId, tail);
      const dryRun = ackParams.dry_run === true || ackParams.dry_run === 'true';
      const artifactPath =
        String(ackParams.artifact || ackParams.artifact_path || '').trim() ||
        undefined;
      const out = await runAckIntakeFromArtifact(projectId, {
        full,
        dryRun,
        artifactPath,
        onStep: (step) => phaseLog(`ack-intake: ${step.action} …`),
      });
      if (out.dry_run) {
        emitOpResult({
          ok: true,
          dry_run: true,
          target_count: out.target_count,
          ack_batches: out.steps?.length ?? 0,
          steps: out.steps,
        });
        return;
      }
      if (!out.acked_batches) {
        emitOpResult({
          ok: true,
          target_count: 0,
          acked_batches: 0,
          note: 'no ack_targets in artifact',
        });
        return;
      }
      emitOpResult(out.compact, {
        ack_intake: {
          target_count: out.target_count,
          acked_batches: out.acked_batches,
        },
      });
      return;
    }
    case 'reply': {
      const params = await busActionParamsFromTail(projectId, tail);
      if (shouldWarmOperatorProjectVisibility()) {
        await warmOperatorProjectVisibility(projectId);
      }
      batch = singleActionBatch('bots.bus.reply', params, projectId, 'mcp-op reply');
      break;
    }
    case 'ask': {
      const params = await busActionParamsFromTail(projectId, tail);
      if (shouldWarmOperatorProjectVisibility()) {
        await warmOperatorProjectVisibility(projectId);
      }
      batch = singleActionBatch('bots.bus.ask', params, projectId, 'mcp-op ask');
      break;
    }
    case 'notify': {
      const channelRaw = tail[0];
      if (!channelRaw || channelRaw.startsWith('-')) {
        console.error('notify requires channel: telegram | cursor-ops | cursor-deploy');
        process.exit(2);
      }
      const channel = normalizeNotifyChannel(channelRaw);
      const { rest, text, textFile } = peelBusTextFlags(tail.slice(1));
      const extra = paramsFromTail(projectId, rest);
      const resolved = await resolveBusText({ text, textFile });
      if (!resolved?.trim()) {
        console.error('notify requires --text or --text-file');
        process.exit(2);
      }
      const step = buildNotifyStep(channel, projectId, resolved, extra);
      const { compact } = await runSingleBatch(
        singleActionBatch(step.action, step.params, projectId, step.label),
        { full, timeoutMs: busNotifyTimeoutMs() },
      );
      emitOpResult(compact);
      return;
    }
    case 'run':
    case 'exec': {
      const action = tail[0];
      if (!action?.includes('.')) {
        usage();
        process.exit(2);
      }
      const params = paramsFromTail(projectId, tail.slice(1));
      batch = singleActionBatch(action, params, projectId, `mcp-op run ${action}`);
      break;
    }
    case 'multi': {
      if (!steps.length) {
        console.error('multi requires at least one --step action k=v ...');
        process.exit(2);
      }
      for (const st of steps) {
        if (!st.params.project_id) st.params.project_id = projectId;
      }
      const multiBatch = {
        context: { project_id: projectId },
        options: operatorBatchOptions('mcp-op multi'),
        steps,
      };
      const { compact } = await runSequentialBatch(multiBatch, {
        full,
        onStep: (step) => phaseLog(`multi: ${step.id || step.action} …`),
      });
      emitOpResult(compact);
      return;
    }
    default:
      console.error(`Unknown command: ${command}`);
      usage();
      process.exit(2);
  }

  const { compact } = await runSingleBatch(batch, { full });
  const wnHints = workNextOperatorHints(compact);
  emitOpResult(compact, wnHints);
}

main().catch((err) => {
  if (err?.code === 'EINTAKELOCK') {
    console.error(
      String(
        err?.message ||
          'mcp_intake_lock_busy — another intake flight is running; retry with --break-lock or mcp:intake:fast',
      ),
    );
    process.exit(2);
  }
  console.error(String(err?.message || err));
  process.exit(1);
});