/** Phase 0 intake completion contract — shared by phased runner and tests. */

const INTAKE_ACTION = 'bots.bus.inbox_operator_intake';

function responseSteps(response) {
  if (Array.isArray(response?.steps)) return response.steps;
  if (Array.isArray(response?.data?.steps)) return response.data.steps;
  return [];
}

export function batchCompleted(response) {
  if (
    !response ||
    response.ok === false ||
    response.success === false ||
    response.partial_success === true
  ) {
    return false;
  }
  const steps = responseSteps(response);
  if (steps.length === 0 || !steps.every((step) => step?.status === 'success')) {
    return false;
  }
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