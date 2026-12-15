#!/usr/bin/env node
/**
 * Unblock WG: operator_closure + optional reclaim (revision from intake artifact).
 * Gene: repo.plugins.operator_mcp_cli.gen1 · SoT ops: plan_ops_closure.py
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  buildOperatorCompleteOps,
  buildOperatorGatesOnlyOps,
} from './lib/mcpWorkGraphCli.mjs';
import { executeBatch } from './lib/mcpOperatorSession.mjs';
import { prefetchOperatorCloseContext } from './lib/mcpWgRun.mjs';
import { compactExecuteSummary } from './lib/mcpCompactSummary.mjs';
import { timeoutMsForAction } from './lib/mcpOpTimeout.mjs';
import { operatorBatchOptions } from './lib/mcpOpPresets.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const INTAKE = join(repoRoot, 'docs', '_generated', 'bus_intake_latest.json');

async function revisionFromIntake() {
  try {
    const raw = JSON.parse(await readFile(INTAKE, 'utf8'));
    const rev = raw.plan_revision ?? raw.graph_revision;
    const n = Number(rev);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

async function runStep(label, batch) {
  const action = batch?.steps?.[0]?.action;
  const raw = await executeBatch(batch, {
    timeoutMs: action ? timeoutMsForAction(action) : undefined,
  });
  const compact = compactExecuteSummary(raw, { full: false });
  console.log(`\n--- ${label} ---\n${JSON.stringify(compact, null, 2)}`);
  return compact?.ok !== false;
}

async function main() {
  const tail = process.argv.slice(2);
  const nodeId =
    tail.find((a) => a.startsWith('node_id='))?.slice('node_id='.length) ||
    'rpt-rpt_08e09ffd536540a3';
  const evidence =
    tail.find((a) => a.startsWith('evidence='))?.slice('evidence='.length) ||
    'operator_closure: founder unblock ladder; cursor-deploy';
  const revArg = tail.find((a) => a.startsWith('if_match_revision='));
  let revision = revArg ? Number(revArg.split('=')[1]) : await revisionFromIntake();
  if (!revision) {
    console.error('No revision — pass if_match_revision= or refresh bus_intake_latest.json');
    process.exit(2);
  }
  const pid = 1;
  const fromStatusArg = tail.find((a) => a.startsWith('from_status='));
  let fromStatus = fromStatusArg?.slice('from_status='.length);
  if (!fromStatusArg) {
    try {
      const ctx = await prefetchOperatorCloseContext(pid, nodeId);
      fromStatus = ctx.status;
      if (!revArg && ctx.revision !== undefined) revision = ctx.revision;
      console.log(
        `prefetch: node_id=${nodeId} status=${fromStatus} if_match_revision=${revision}`,
      );
    } catch (err) {
      console.warn(
        `prefetch skipped (${err.code || err.message}) — default from_status=ready revision=${revision}`,
      );
      fromStatus = 'ready';
    }
  }
  fromStatus = fromStatus || 'ready';
  const gatesOnly =
    tail.includes('--gates-only') ||
    ['completed', 'cancelled'].includes(String(fromStatus).toLowerCase());
  const ops = gatesOnly
    ? buildOperatorGatesOnlyOps(nodeId, evidence)
    : buildOperatorCompleteOps(nodeId, evidence, { fromStatus });
  const closeBatch = {
    context: { project_id: pid },
    options: operatorBatchOptions('wg-unblock-ladder close'),
    steps: [
      {
        id: 'close',
        action: 'agents.plan_patch',
        params: { project_id: pid, if_match_revision: revision, ops },
      },
    ],
  };
  const reclaimBatch = {
    context: { project_id: pid },
    options: operatorBatchOptions('wg-unblock-ladder reclaim'),
    steps: [
      {
        id: 'reclaim',
        action: 'agents.plan_reclaim_stale',
        params: { project_id: pid, dry_run: false, home: 'project' },
      },
    ],
  };
  const doReclaim = !tail.includes('--no-reclaim');
  const okClose = await runStep('operator_closure plan_patch', closeBatch);
  if (!okClose) process.exitCode = 1;
  if (doReclaim && okClose) {
    const okReclaim = await runStep('plan_reclaim_stale', reclaimBatch);
    if (!okReclaim) process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});