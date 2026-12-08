/** One-shot slice visibility warm-up (cold MCP pid=1 bus / ack). */

import { runSingleBatch, singleActionBatch } from './mcpOpBatch.mjs';

export async function warmOperatorProjectVisibility(projectId) {
  await runSingleBatch(
    singleActionBatch('projects.get_projects', {}, projectId, 'mcp-op project warm'),
    { full: false },
  ).catch(() => {});
}