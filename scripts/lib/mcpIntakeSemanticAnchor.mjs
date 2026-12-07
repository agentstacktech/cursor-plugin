/**
 * Stable goal text for operator mutate batches (W2-05 / arch-goal-text-gating).
 */
export const INTAKE_MUTATE_SEMANTIC_GOAL = 'platform_intake_operator_mutate_v1';

/** @param {object} batch execute batch */
export function stampIntakeMutateSemantic(batch) {
  const ctx = batch?.context && typeof batch.context === 'object' ? batch.context : {};
  const opts = batch?.options && typeof batch.options === 'object' ? batch.options : {};
  return {
    ...batch,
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