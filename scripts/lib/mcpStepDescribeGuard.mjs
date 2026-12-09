/**
 * Fail fast when discovery.describe steps omit params.action (operator UX).
 */

export function guardDiscoveryDescribeSteps(batch) {
  const steps = Array.isArray(batch?.steps) ? batch.steps : [];
  for (const step of steps) {
    const action = String(step?.action || '').trim();
    if (action !== 'discovery.describe') continue;
    const params = step?.params && typeof step.params === 'object' ? step.params : {};
    if (!String(params.action || '').trim()) {
      const err = new Error(
        "discovery.describe requires params.action=<canonical MCP tool id> — run discovery.list first",
      );
      err.code = 'action_required';
      throw err;
    }
  }
  return batch;
}