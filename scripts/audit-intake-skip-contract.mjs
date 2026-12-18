#!/usr/bin/env node
/**
 * CI: skip-tail reuses fresh metrics and repairs once only when the cache is stale/missing.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const sot = join(
  root,
  'provided_plugins/cursor-plugin/scripts/lib/mcpIntakeArtifact.mjs',
);
const bundled = join(
  root,
  'provided_plugins/vscode-plugin/bundled/cursor-plugin/scripts/lib/mcpIntakeArtifact.mjs',
);

/** @param {string} src @param {string} label */
function assertSkipContract(src, label) {
  const marker = 'if (intakeTailSkipsBacklogSummary() && !reportsStep) {';
  const start = src.indexOf(marker);
  if (start < 0) throw new Error(`${label}: missing skip-tail metrics branch`);
  const open = src.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    if (src[i] === '}') depth -= 1;
    if (depth === 0) {
      end = i + 1;
      break;
    }
  }
  const branch = src.slice(start, end);
  const cacheRead = branch.indexOf('readRecentArtifactOpenCounts(pid, planRevN)');
  const cachedReturn = branch.indexOf('if (carried?.open_count != null) return false;');
  const missingReturn = branch.indexOf('return true;');
  if (
    !branch.includes("b.orphan_count_source === 'skip_orphan_zero'") ||
    cacheRead < 0 ||
    cachedReturn < cacheRead ||
    missingReturn < cachedReturn
  ) {
    throw new Error(`${label}: skip-tail must reuse fresh cached metrics and repair only when they are missing`);
  }
  if (!/function skipOrphanZeroBacklog/.test(src)) {
    throw new Error(`${label}: missing skipOrphanZeroBacklog helper`);
  }
  if (!/orphan_count_source: 'skip_orphan_zero'/.test(src)) {
    throw new Error(`${label}: skip_orphan_zero source label missing`);
  }
}

let ok = true;
try {
  const a = readFileSync(sot, 'utf8');
  const b = readFileSync(bundled, 'utf8');
  assertSkipContract(a, 'cursor-plugin SoT');
  assertSkipContract(b, 'vscode bundled');
  if (a !== b) {
    console.error(
      'audit-intake-skip-contract: mcpIntakeArtifact.mjs drift — run provided_plugins/vscode-plugin/scripts/sync-cursor-bundle.mjs',
    );
    ok = false;
  }
} catch (err) {
  console.error(String(err?.message || err));
  ok = false;
}

if (!ok) process.exit(1);
console.log('audit-intake-skip-contract: OK');
