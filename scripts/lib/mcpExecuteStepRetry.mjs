/**
 * Per-step MCP retries (registry warming) — complements HTTP-level shed retry.
 */

import { sleep } from '../../plugins/agentstack/lib/plugin-kernel/mcpTransportPolicy.mjs';
import { responseSteps } from './mcpIntakePhased.mjs';

export function stepErrorCode(step, envelope) {
  if (!step) return envelope?.failed_step_error_code || '';
  return String(
    step.error_code ||
      step.result?.data?.error_code ||
      step.result?.error_code ||
      envelope?.failed_step_error_code ||
      '',
  ).trim();
}

export function isRegistryWarmingStep(step, envelope) {
  return stepErrorCode(step, envelope) === 'registry_warming';
}

export function registryWarmingDelayMs(step, envelope) {
  const ms = Number(
    step?.retry_after_ms ??
      step?.result?.data?.retry_after_ms ??
      envelope?.retry_after_ms ??
      envelope?.data?.retry_after_ms ??
      2200,
  );
  if (!Number.isFinite(ms) || ms <= 0) return 2200;
  return Math.min(ms, 60_000);
}

/**
 * One registry-warming retry for a single-step execute envelope.
 * @param {object} part — execute response
 * @param {() => Promise<object>} retryFn
 */
export async function maybeRetryRegistryWarmingStep(part, retryFn) {
  const steps = responseSteps(part);
  const step = steps[0];
  if (!isRegistryWarmingStep(step, part)) return part;
  await sleep(registryWarmingDelayMs(step, part));
  return retryFn();
}