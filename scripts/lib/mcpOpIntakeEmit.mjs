/** Intake stdout envelope (progress file hint when stdout is piped). */

import { opProgressLogPath } from './mcpOpProgress.mjs';

export function printIntakeResult(result, { full = false } = {}) {
  const payload = {
    ...result.compact,
    artifact: result.artifact,
    timings_ms: result.timings_ms,
  };
  if (!process.stdout?.isTTY) {
    payload.progress_log = opProgressLogPath();
  }
  if (full && result.raw) {
    payload.execute = result.raw;
  }
  console.log(JSON.stringify(payload, null, 2));
  if (!result.collectionOk) process.exitCode = 1;
}