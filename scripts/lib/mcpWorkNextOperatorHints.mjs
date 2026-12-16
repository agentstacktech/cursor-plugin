/** Rank_only work_next — claim prep hints for mcp-op work-next (WG-P-14 honesty). */

const FULL_CLAIM_TAIL =
  'detail=full include_execution_eligibility=true';

export function workNextOperatorHints(compact) {
  const summary = compact?.summary;
  if (!summary || summary.kind !== 'agents.work_next') {
    return undefined;
  }
  const hc = summary.hydrate_contract || {};
  const rankOnly =
    String(hc.mode || '').toLowerCase() === 'rank_only' ||
    summary.claim_allowed === false ||
    hc.claim_allowed === false;
  if (!rankOnly) {
    return undefined;
  }
  return {
    operator_claim_requires_full_hydrate: true,
    before_claim: `npm run mcp:op -- work-next ${FULL_CLAIM_TAIL}`,
    operator_note:
      hc.operator_note ||
      'Compact poll used rank_only hydrate — run full eligibility before plan_claim.',
  };
}