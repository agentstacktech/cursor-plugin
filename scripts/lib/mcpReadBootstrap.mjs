/** Read-channel bootstrap — recipe mcp_read_bootstrap on agentstack.read */

import { operatorBatchOptions } from './mcpOpPresets.mjs';

export function readBootstrapBatch(projectId) {
  const pid = Number(projectId);
  return {
    context: { project_id: pid },
    options: {
      ...operatorBatchOptions('mcp-op read-bootstrap'),
      recipe_id: 'mcp_read_bootstrap',
      continueOnError: true,
    },
    steps: [],
  };
}