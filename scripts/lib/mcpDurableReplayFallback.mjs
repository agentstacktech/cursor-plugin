/**
 * When async enqueue hits a legacy idempotency conflict, return the durable receipt via job_status.
 */

export function durableJobIdFromBatch(batch, ownerUserId = 0) {
  const key = String(batch?.options?.idempotency_key || '').trim();
  if (!batch?.options?.async || !key) return null;
  const pid = Number(batch?.context?.project_id || 1) || 1;
  const uid = Number(
    ownerUserId || batch?.context?.user_id || batch?.context?.current_user?.user_id || 1,
  ) || 1;
  return `mcp-${uid}-${pid}-${key}`;
}

export function isDurableIdempotencyConflictMessage(message) {
  return /work_item_idempotency_conflict_without_claim|idempotency_scope_conflict/i.test(
    String(message || ''),
  );
}

/**
 * @param {object} batch
 * @param {(part: object, opts?: object) => Promise<object>} executeBatch
 * @param {{ timeoutMs?: number, ownerUserId?: number }} opts
 */
export async function tryDurableReplayViaJobStatus(batch, executeBatch, opts = {}) {
  const jobId = durableJobIdFromBatch(batch, opts.ownerUserId);
  if (!jobId) return null;
  const pollBatch = {
    context:
      batch?.context && typeof batch.context === 'object'
        ? { ...batch.context }
        : { project_id: 1 },
    steps: [
      {
        id: 'durable_replay_poll',
        action: 'discovery.job_status',
        params: { job_id: jobId },
      },
    ],
    options: { stopOnError: true, execution_intent: 'direct' },
  };
  return executeBatch(pollBatch, { timeoutMs: opts.timeoutMs });
}