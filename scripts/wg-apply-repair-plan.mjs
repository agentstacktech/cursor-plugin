#!/usr/bin/env node
/**
 * Propose + apply agents.plan_* repair_plan in one shot (pid=1 ops).
 * Usage: node scripts/wg-apply-repair-plan.mjs [node_id]
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mcp = join(scriptDir, 'mcp-execute.mjs');
const nodeId = process.argv[2] || 'rpt-rpt_c934bb80bb3443b9';

function run(action, params) {
  const raw = execFileSync(
    'node',
    [mcp, '--project-id', '1', action, '--params', JSON.stringify(params)],
    { encoding: 'utf8', maxBuffer: 25 * 1024 * 1024 },
  );
  return JSON.parse(raw);
}

const propose = run('agents.plan_propose', {
  project_id: 1,
  mode: 'repair_plan',
  node_id: nodeId,
});
const prop =
  propose?.data?.data?.proposal ??
  propose?.data?.proposal ??
  propose?.data?.steps?.[0]?.result?.data?.proposal;
if (!prop) {
  console.error('proposal missing', JSON.stringify(propose).slice(0, 800));
  process.exit(1);
}
const apply = run('agents.plan_apply_proposal', {
  project_id: 1,
  proposal: prop,
  if_match_revision: prop.base_graph_revision,
});
console.log(
  JSON.stringify({
    node_id: nodeId,
    proposal_id: prop.proposal_id,
    base_revision: prop.base_graph_revision,
    apply_ok: apply?.data?.ok ?? apply?.ok,
  }),
);