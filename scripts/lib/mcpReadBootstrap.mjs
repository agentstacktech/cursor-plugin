/** Read-channel bootstrap — recipe mcp_read_bootstrap on agentstack.read */

export function readBootstrapBatch(projectId) {
  const pid = Number(projectId);
  return {
    context: { project_id: pid },
    options: {
      recipe_id: 'mcp_read_bootstrap',
      continueOnError: true,
      goal: 'mcp-op read-bootstrap',
    },
    steps: [],
  };
}