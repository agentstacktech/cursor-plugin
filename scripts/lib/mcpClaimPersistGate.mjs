/**
 * Claim persist honesty — mirrors shared/work_graph/claim_persist_gate.py (operator CLI).
 */

export const PLAN_CLAIM_CONFLICT_CODES = new Set([
  'wip_full',
  'plan_revision_conflict',
  'plan_claim_owner_conflict',
  'ecosystem_slice_busy',
  'claim_persist_skipped',
  'claim_persist_failed',
]);

/** Claim failures where ecosystem_slice_busy retry cannot help (operator fast-fail). */
export const PLAN_CLAIM_NO_SLICE_RETRY_CODES = new Set([
  'claim_persist_skipped',
  'claim_persist_failed',
  'node_not_found',
  'already_claimed',
  'invalid_parameters',
  'plan_claim_owner_conflict',
  'planning_blocked',
]);

/**
 * @param {unknown} raw
 * @param {unknown} compact
 */
export function planClaimTerminalNoSliceRetry(raw, compact) {
  const roots = [raw, compact].filter((x) => x && typeof x === 'object');
  for (const root of roots) {
    const steps = Array.isArray(root.steps) ? root.steps : [];
    const claimStep =
      steps.find((s) => s && (s.action === 'agents.plan_claim' || s.id === 'claim')) ||
      (root.action === 'agents.plan_claim' ? root : null);
    if (claimStep) {
      const data = planClaimDataFromStep(claimStep);
      if (data && typeof data === 'object') {
        const tl = data.task_list;
        if (tl && typeof tl === 'object') {
          const gate = claimPatchPersistGate(
            tl,
            Number(data.previous_revision || 0),
            Number(data.new_revision ?? data.revision ?? 0),
          );
          const gateCode = String(gate?.error_code || gate?.error || '').trim();
          if (gateCode && PLAN_CLAIM_NO_SLICE_RETRY_CODES.has(gateCode)) return true;
        }
      }
      const reconciled = reconcileClaimReceiptPersist(
        data && typeof data === 'object' ? { ...data } : {},
      );
      const code = String(
        reconciled.error_code ||
          reconciled.error ||
          claimStep.error_code ||
          (typeof claimStep.error === 'string' ? claimStep.error : claimStep.error?.code) ||
          '',
      ).trim();
      if (code && PLAN_CLAIM_NO_SLICE_RETRY_CODES.has(code)) return true;
    }
    const top = String(root.error_code || root.error || '').trim();
    if (top && PLAN_CLAIM_NO_SLICE_RETRY_CODES.has(top)) return true;
  }
  return false;
}

/**
 * @param {Record<string, unknown>} payload — patch receipt or task_list body
 * @param {number} previousRevision
 * @param {number | undefined} liveRevision
 * @returns {Record<string, unknown> | null}
 */
export function claimPatchPersistGate(payload, previousRevision, liveRevision) {
  if (!payload || typeof payload !== 'object') {
    return {
      error: 'claim_persist_failed',
      error_code: 'claim_persist_failed',
      previous_revision: previousRevision,
      new_revision: liveRevision ?? previousRevision,
      claim_count: 0,
    };
  }
  if (payload.ecosystem_slice_busy) {
    const retryMs = Number(payload.retry_after_ms ?? 2000);
    return {
      error: 'ecosystem_slice_busy',
      error_code: 'ecosystem_slice_busy',
      ecosystem_slice_busy: true,
      retry_after_ms: Number.isFinite(retryMs) && retryMs > 0 ? retryMs : 2000,
      previous_revision: previousRevision,
      new_revision: liveRevision ?? previousRevision,
      claim_count: 0,
    };
  }
  const newRev = Number(
    payload.new_revision ??
      payload.revision ??
      liveRevision ??
      previousRevision ??
      0,
  );
  const skipped = Boolean(payload.semantic_noop || payload.plan_patch_skipped);
  const prevI = Number(previousRevision || 0);
  if (skipped || (prevI > 0 && newRev <= prevI)) {
    return {
      error: 'claim_persist_skipped',
      error_code: 'claim_persist_skipped',
      plan_patch_skipped: payload.plan_patch_skipped,
      previous_revision: previousRevision,
      new_revision: newRev,
      claim_count: 0,
    };
  }
  return null;
}

/**
 * Drop false `claimed` when nested task_list shows busy/noop (pre-ship backend honesty).
 * @param {Record<string, unknown>} out
 * @returns {Record<string, unknown>}
 */
export function reconcileClaimReceiptPersist(out) {
  if (!out || typeof out !== 'object') return out;
  const claimed = out.claimed;
  if (!Array.isArray(claimed) || !claimed.length) return out;

  const prev = Number(out.previous_revision || 0);
  const live = Number(out.new_revision ?? out.revision ?? prev);
  const tl =
    out.task_list && typeof out.task_list === 'object'
      ? { .../** @type {Record<string, unknown>} */ (out.task_list) }
      : {};
  for (const key of [
    'ecosystem_slice_busy',
    'retry_after_ms',
    'semantic_noop',
    'plan_patch_skipped',
    'reason',
    'persist_ms',
    'new_revision',
    'revision',
  ]) {
    if (out[key] !== undefined && tl[key] === undefined) tl[key] = out[key];
  }
  const gate = claimPatchPersistGate(tl, prev, live);
  if (!gate) return out;

  return {
    ...out,
    claimed: [],
    ok: false,
    claim_count: 0,
    ...gate,
    blocked_reason: gate.error_code ?? gate.error,
  };
}

/**
 * @param {Record<string, unknown> | null | undefined} data — plan_claim step data
 */
export function planClaimReceiptOk(data) {
  const reconciled = reconcileClaimReceiptPersist(
    data && typeof data === 'object' ? { ...data } : {},
  );
  const code = String(reconciled.error_code || reconciled.error || '').trim();
  if (code && PLAN_CLAIM_CONFLICT_CODES.has(code)) return false;
  if (reconciled.ok === false) return false;
  return Array.isArray(reconciled.claimed) && reconciled.claimed.length > 0;
}

/**
 * @param {import('./mcpIntakePhased.mjs').McpStep | undefined} step
 */
export function planClaimDataFromStep(step) {
  if (!step) return {};
  const data = step.result?.data;
  if (data && typeof data === 'object') return data;
  if (step.summary && typeof step.summary === 'object') return step.summary;
  return {};
}