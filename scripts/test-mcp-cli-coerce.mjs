#!/usr/bin/env node
import assert from 'node:assert/strict';
import { coerceCliParamValue, parseKeyValueRestParams } from './mcp-execute.mjs';
import { peelBusTextFlags } from './lib/mcpBusCli.mjs';
import { normalizeStepParams } from './lib/mcpOpParams.mjs';

assert.equal(coerceCliParamValue('1', 'project_id'), 1);
assert.equal(coerceCliParamValue('1', 'limit'), 1);
assert.equal(coerceCliParamValue('true', 'dry_run'), true);
assert.equal(coerceCliParamValue('09307182', 'file_id'), '09307182');
assert.equal(coerceCliParamValue('12', 'storage_file_id'), '12');

const norm = normalizeStepParams(1, { project_id: '1', limit: '5' });
assert.equal(norm.project_id, 1);
assert.equal(norm.limit, 5);

const tenantScan = normalizeStepParams(1, { project_id: '1752', scan_profile: 'lite' });
assert.equal(tenantScan.project_id, 1752);
assert.equal(tenantScan.scan_profile, 'lite');

const batchIds = ['rpt_a', 'rpt_b'];
const batch = normalizeStepParams(1, {
  report_ids: batchIds,
  include_body: true,
  envelope: { mode: 'compact' },
});
assert.deepEqual(batch.report_ids, batchIds);
assert.equal(batch.include_body, true);
assert.deepEqual(batch.envelope, { mode: 'compact' });

const archiveCsv = parseKeyValueRestParams([
  'archive_ids=pl-a,pl-b',
]);
assert.deepEqual(archiveCsv.archive_ids, ['pl-a', 'pl-b']);
const archiveOne = parseKeyValueRestParams(['archive_ids=pl-only']);
assert.deepEqual(archiveOne.archive_ids, ['pl-only']);
const nodeCsv = parseKeyValueRestParams(['node_ids=hl-a,hl-b']);
assert.deepEqual(nodeCsv.node_ids, ['hl-a', 'hl-b']);
const nodeOne = parseKeyValueRestParams(['node_ids=hl-only']);
assert.deepEqual(nodeOne.node_ids, ['hl-only']);
const messageCsv = parseKeyValueRestParams(['message_ids=mid-a,mid-b']);
assert.deepEqual(messageCsv.message_ids, ['mid-a', 'mid-b']);
const messageOne = parseKeyValueRestParams(['message_ids=mid-only']);
assert.deepEqual(messageOne.message_ids, ['mid-only']);

const adminRepair = normalizeStepParams(
  1,
  { dry_run: true, limit: '50' },
  'admin.database.repair_8dna_missing_slices',
);
assert.equal(adminRepair.project_id, undefined);

const createProject = normalizeStepParams(1, { name: 'Demo' }, 'projects.create_project');
assert.equal(createProject.project_id, undefined);
assert.equal(createProject.name, 'Demo');

const wn = normalizeStepParams(1, { detail: 'compact' }, 'agents.work_next');
assert.equal(wn.rank_only, true);
assert.equal(wn.detail, 'compact');
const wnFull = normalizeStepParams(
  1,
  { detail: 'full', include_execution_eligibility: true },
  'agents.work_next',
);
assert.notEqual(wnFull.rank_only, true);

const peeled = peelBusTextFlags([
  'reply_target=cursor-ops',
  '--text',
  'hello',
  'dry_run=true',
]);
assert.equal(peeled.text, 'hello');
assert.deepEqual(peeled.rest, ['reply_target=cursor-ops', 'dry_run=true']);

console.log('✔ mcp CLI coerce + bus text flags');