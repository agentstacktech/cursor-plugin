#!/usr/bin/env node
/**
 * CI: Phase 0 skip-tail must not re-trigger artifact repair (t67/t70 regression guard).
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
  if (
    !/if \(intakeTailSkipsBacklogSummary\(\) && !reportsStep\) \{\s*return false;/s.test(
      src,
    )
  ) {
    throw new Error(`${label}: skip tail without reports must return false (metrics not missing)`);
  }
  if (
    /if \(intakeTailSkipsBacklogSummary\(\) && !reportsStep\) \{\s*return true;/s.test(
      src,
    )
  ) {
    throw new Error(`${label}: forbidden skip-tail repair regression (return true)`);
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