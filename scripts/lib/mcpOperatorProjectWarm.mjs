/** One-shot slice visibility warm-up (cold MCP pid=1 bus / ack). */

import { runSingleBatch, singleActionBatch } from './mcpOpBatch.mjs';

/** Off by default — saves ~1 HTTP round trip per ack/reply; opt in with AGENTSTACK_MCP_OP_PROJECT_WARM=1 */
export function shouldWarmOperatorProjectVisibility() {
  const v = String(process.env.AGENTSTACK_MCP_OP_PROJECT_WARM || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

export async function warmOperatorProjectVisibility(projectId) {
  await runSingleBatch(
    singleActionBatch('projects.get_projects', {}, projectId, 'mcp-op project warm'),
    { full: false },
  ).catch(() => {});
}