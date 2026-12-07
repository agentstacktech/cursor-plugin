import { ensureDirectExecutionIntent } from '../../plugins/agentstack/lib/plugin-kernel/batchSemanticAnchor.mjs';

/**
 * Stable goal text for operator mutate batches (W2-05 / arch-goal-text-gating).
 */
export const INTAKE_MUTATE_SEMANTIC_GOAL = 'platform_intake_operator_mutate_v1';

/** @param {object} batch execute batch */
export function stampIntakeMutateSemantic(batch) {
  const anchored = ensureDirectExecutionIntent(
    batch && typeof batch === 'object' ? batch : { steps: [] },
  );
  const ctx =
    anchored?.context && typeof anchored.context === 'object' ? anchored.context : {};
  const opts =
    anchored?.options && typeof anchored.options === 'object' ? anchored.options : {};
  return {
    ...anchored,
    context: {
      ...ctx,
      goal_text: INTAKE_MUTATE_SEMANTIC_GOAL,
      semantic_anchor: INTAKE_MUTATE_SEMANTIC_GOAL,
    },
    options: {
      ...opts,
      execution_intent: opts.execution_intent || 'direct',
      goal_text: INTAKE_MUTATE_SEMANTIC_GOAL,
      goal: opts.goal || INTAKE_MUTATE_SEMANTIC_GOAL,
    },
  };
}