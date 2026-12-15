/**
 * Run each execute step in its own HTTP call — avoids one slow step blocking the batch.
 */

import { executeBatch } from './mcpOperatorSession.mjs';
import { mergeExecuteViews, clientTimeoutEnvelope } from './mcpIntakePhased.mjs';
import { maybeRetryRegistryWarmingStep } from './mcpExecuteStepRetry.mjs';
import { timeoutMsForAction } from './mcpOpTimeout.mjs';
import { planRevisionFromExecute } from './mcpOpStepData.mjs';

/**
 * @param {object} batch — full multi-step batch
 * @param {{ onStep?: (step: object) => void }} [opts]
 */
export async function executeStepsSequential(batch, opts = {}) {
  const steps = Array.isArray(batch?.steps) ? batch.steps : [];
  const parts = [];
  for (let i = 0; i < steps.length; i++) {
    let step = steps[i];
    if (
      opts.revisionHandoff !== false &&
      i > 0 &&
      step?.action === 'agents.work_next' &&
      steps[i - 1]?.action === 'agents.plan_get' &&
      parts.length
    ) {
      const rev = planRevisionFromExecute(parts[parts.length - 1]);
      if (rev !== undefined) {
        step = {
          ...step,
          params: {
            ...(step.params || {}),
            graph_revision: rev,
            plan_revision: rev,
          },
        };
      }
    }
    opts.onStep?.(step);
    const traceBase =
      batch.options?.operator_trace || batch.options?.goal || 'mcp-op multi';
    const { goal: _dropGoal, ...restOpts } = batch.options || {};
    const mini = {
      context: batch.context,
      options: {
        ...restOpts,
        execution_intent: restOpts.execution_intent || 'direct',
        operator_trace: `${traceBase}:${step.id || step.action}`,
      },
      steps: [step],
    };
    const timeoutMs =
      typeof opts.timeoutMsForStep === 'function'
        ? opts.timeoutMsForStep(step)
        : timeoutMsForAction(step.action);
    try {
      const batchOpts = {
        timeoutMs,
        ...(opts.executeOpts && typeof opts.executeOpts === 'object'
          ? opts.executeOpts
          : {}),
      };
      let part = await executeBatch(mini, batchOpts);
      part = await maybeRetryRegistryWarmingStep(part, () =>
        executeBatch(mini, batchOpts),
      );
      if (part && typeof part === 'object') {
        if (step.id) part._operator_step_id = step.id;
        if (step.action) part._operator_step_action = step.action;
      }
      parts.push(part);
    } catch (err) {
      const msg = String(err?.message || err);
      const timedOut = /aborted|timeout/i.test(msg);
      parts.push(
        timedOut
          ? clientTimeoutEnvelope(
              mini.options.operator_trace || mini.options.goal,
              step.id || step.action,
              step.action,
            )
          : {
              ok: false,
              success: false,
              partial_success: true,
              steps: [
                {
                  id: step.id,
                  action: step.action,
                  status: 'error',
                  error_code: 'client_error',
                  error_message: msg,
                },
              ],
            },
      );
    }
  }
  return mergeExecuteViews(parts);
}