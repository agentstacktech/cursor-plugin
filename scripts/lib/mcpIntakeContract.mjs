/** Phase 0 intake completion contract — shared by phased runner and tests. */

import { batchHonestPartial } from './mcpCompactSummary.mjs';
import { responseSteps } from './mcpIntakePhased.mjs';

const INTAKE_ACTION = 'bots.bus.inbox_operator_intake';

export function intakeInboxComplete(response) {
  const steps = responseSteps(response);
  const inboxStep = steps.find(
    (step) => step?.id === 'inbox' && step?.action === INTAKE_ACTION,
  );
  if (!inboxStep) return false;
  const result = inboxStep.result;
  const payload = result?.data && typeof result.data === 'object' ? result.data : result;
  if (!payload || typeof payload !== 'object') return false;
  if (typeof payload.poll_status === 'string') {
    return (
      payload.poll_status === 'complete' && payload.unacked_inbound_count_complete === true
    );
  }
  const rows = payload.by_handle;
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.every((row) => row?.ok === true && row?.unacked_count_complete === true)
  );
}

export function batchCompleted(response) {
  if (!response) return false;
  const steps = responseSteps(response);
  const honestPartial = batchHonestPartial(response, steps);
  if (response.ok === false && !honestPartial) return false;
  if (response.success === false && !honestPartial) return false;
  if (response.partial_success === true && !honestPartial) return false;
  if (steps.length === 0 || !steps.every((step) => step?.status === 'success')) {
    return false;
  }
  return intakeInboxComplete(response);
}