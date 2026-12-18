#!/usr/bin/env node
/** Intake tail wg params stay in sync with wg-loop SoT; plan uses revision-only slice. */
import assert from 'node:assert/strict';
import {
  ingestOrphansParams,
  intakeBacklogSummaryParams,
  intakeIngestDryRunProbeEnabled,
  intakeTailSkipsBacklogSummary,
  intakeWorkNextParams,
  platformIntakeTailBatch,
  platformIntakeWhoamiInboxTailBatch,
  platformIntakeWhoamiTailBatch,
} from './lib/mcpOpPresets.mjs';
import { revisionOnlyPlanGetParams } from './lib/mcpWgPresets.mjs';

const prevSkipOrphan = process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO;
process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO = '0';
const restoreSkipOrphan = () => {
  if (prevSkipOrphan === undefined) {
    delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO;
  } else {
    process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO = prevSkipOrphan;
  }
};

const prevFullDefault = process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG;
delete process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG;
const tailBatch = platformIntakeTailBatch(1);
const tail = tailBatch.steps;
assert.equal(tailBatch.options.continueOnError, true);
const tailPlan = tail.find((s) => s.id === 'plan');
const tailReports = tail.find((s) => s.id === 'reports');
const tailWg = tail.find((s) => s.id === 'wg');
assert.deepEqual(tailPlan?.params, revisionOnlyPlanGetParams(1));
assert.deepEqual(tailReports?.params, intakeBacklogSummaryParams(1));
assert.equal(tailReports?.params.manifest_only, true);
assert.equal(tailReports?.params.limit, 50);

if (prevFullDefault === undefined) {
  delete process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG;
} else {
  process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG = prevFullDefault;
}
const prevFull = process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG;
process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG = '1';
try {
  const fullReports = intakeBacklogSummaryParams(1);
  assert.equal(fullReports.manifest_only, false);
  assert.equal(fullReports.limit, 200);
} finally {
  if (prevFull === undefined) {
    delete process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG;
  } else {
    process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG = prevFull;
  }
}
assert.deepEqual(tailWg?.params, intakeWorkNextParams(1));
const whoamiTail = platformIntakeWhoamiTailBatch(1).steps;
assert.equal(whoamiTail.length, 4);
assert.equal(whoamiTail[0].id, 'whoami');
assert.deepEqual(whoamiTail.slice(1).map((s) => s.id), ['plan', 'reports', 'wg']);

const whoamiInboxTail = platformIntakeWhoamiInboxTailBatch(1).steps;
assert.equal(whoamiInboxTail.length, 5);
assert.deepEqual(
  whoamiInboxTail.map((s) => s.id),
  ['whoami', 'inbox', 'plan', 'reports', 'wg'],
);

assert.equal(intakeIngestDryRunProbeEnabled(), false);
const prevIngestProbe = process.env.AGENTSTACK_MCP_INTAKE_INGEST_PROBE;
process.env.AGENTSTACK_MCP_INTAKE_INGEST_PROBE = '1';
try {
  assert.equal(intakeIngestDryRunProbeEnabled(), true);
  const probeTail = platformIntakeTailBatch(1).steps;
  const ingestProbe = probeTail.find((s) => s.id === 'ingest_probe');
  assert.ok(ingestProbe);
  assert.equal(ingestProbe.action, 'diagnostics.reports.ingest_orphans');
  assert.deepEqual(ingestProbe.dependsOn, ['reports']);
  assert.deepEqual(ingestProbe.params, ingestOrphansParams(1));
  assert.deepEqual(
    probeTail.map((s) => s.id),
    ['plan', 'reports', 'ingest_probe', 'wg'],
  );
} finally {
  if (prevIngestProbe === undefined) {
    delete process.env.AGENTSTACK_MCP_INTAKE_INGEST_PROBE;
  } else {
    process.env.AGENTSTACK_MCP_INTAKE_INGEST_PROBE = prevIngestProbe;
  }
}

restoreSkipOrphan();

const prevFullSkip = process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG;
process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG = '1';
try {
  assert.equal(intakeTailSkipsBacklogSummary(), false);
  const fullTail = platformIntakeTailBatch(1).steps;
  assert.ok(fullTail.some((s) => s.id === 'reports'));
} finally {
  if (prevFullSkip === undefined) {
    delete process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG;
  } else {
    process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG = prevFullSkip;
  }
}

const prevSkipBacklog = process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = '1';
try {
  const wgSkip = intakeWorkNextParams(1);
  assert.equal(wgSkip.rank_only, true);
  assert.equal(wgSkip.intake_only, true);
  assert.deepEqual(wgSkip.expand, undefined);
} finally {
  if (prevSkipBacklog === undefined) {
    delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
  } else {
    process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = prevSkipBacklog;
  }
}

console.log('✔ intake tail plan/wg params (revision-only plan + wg-loop work_next)');
console.log('✔ skip-inbox whoami+tail batch is whoami + platformIntakeTailBatch');
console.log('✔ default whoami+inbox+tail single HTTP batch (5 steps)');