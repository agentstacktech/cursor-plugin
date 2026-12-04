/**
 * Failed-batch UI fields — mirror SDK parseMcpExecuteUiOutcome (subset).
 * @see agentstack-unified-sdk/packages/core/src/mcp/parseMcpExecuteUiOutcome.ts
 */
import { responseSteps } from './mcpIntakePhased.mjs';

export function extractFailedStepMeta(executeResponse) {
  const root = executeResponse?.data ?? executeResponse;
  if (!root || typeof root !== 'object') {
    return {};
  }
  const idx =
    root.failed_step_index ??
    root.failed_step ??
    executeResponse?.failed_step_index;
  const action =
    root.failed_step_action ?? executeResponse?.failed_step_action;
  const code =
    root.failed_step_error_code ??
    root.error_code ??
    executeResponse?.failed_step_error_code;
  const steps = responseSteps(executeResponse);
  const failedIds = steps
    .filter((s) => String(s?.status || '').toLowerCase() === 'error')
    .map((s) => s.id)
    .filter(Boolean);
  const slice = root.instruction_slice ?? executeResponse?.instruction_slice;
  let recoveryHint;
  if (slice && typeof slice === 'object' && code) {
    const wb = slice.when_blocked;
    if (wb && typeof wb === 'object' && wb[code]) {
      recoveryHint = String(wb[code]).slice(0, 240);
    }
  }
  return {
    failed_step_index: idx,
    failed_step_action: action,
    error_code: code,
    failed_step_ids: failedIds.length ? failedIds : undefined,
    recovery_hint: recoveryHint,
  };
}