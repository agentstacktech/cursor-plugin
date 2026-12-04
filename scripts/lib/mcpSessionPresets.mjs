/** Session + preflight ladder (mcp_session_setup). */

export function sessionSetupBatch(projectId) {
  const pid = Number(projectId);
  return {
    context: { project_id: pid },
    options: { stopOnError: true, goal: 'mcp-op session-setup' },
    steps: [
      { id: 'profile', action: 'auth.get_profile', params: { project_id: pid } },
      { id: 'preflight', action: 'preflight.check', params: { project_id: pid } },
    ],
  };
}

export function preflightBatch(projectId, params) {
  const pid = Number(projectId);
  return {
    context: { project_id: pid },
    options: { stopOnError: true, goal: 'mcp-op preflight' },
    steps: [{ id: 'preflight', action: 'preflight.check', params: { project_id: pid, ...params } }],
  };
}