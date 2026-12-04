/**
 * parseMcpOpArgv — flag scan must advance index (no infinite loop on --skip-inbox).
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMcpOpArgv } from './lib/mcpOpArgv.mjs';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const mcpOp = join(here, 'mcp-op.mjs');

test('parseMcpOpArgv advances on standalone flags', () => {
  const p = parseMcpOpArgv(['intake', '--skip-inbox', '--write-artifact', '--project-id', '2']);
  assert.equal(p.command, 'intake');
  assert.equal(p.skipInboxCli, true);
  assert.equal(p.writeArtifact, true);
  assert.equal(p.projectId, 2);
});

test('parseMcpOpArgv --step collects chunks via hook', () => {
  const chunks = [];
  const p = parseMcpOpArgv(
    ['multi', '--step', 'agents.plan_get', 'detail=compact', '--project-id', '1'],
    { onStepChunk: (c) => chunks.push(c) },
  );
  assert.equal(p.command, 'multi');
  assert.equal(chunks.length, 1);
  assert.deepEqual(chunks[0], ['agents.plan_get', 'detail=compact']);
});

test('intake --skip-inbox completes end-to-end', async () => {
  let stdout = '';
  try {
    const out = await execFileAsync(
      process.execPath,
      [mcpOp, 'intake', '--skip-inbox', '--project-id', '1'],
      {
        cwd: join(here, '../../..'),
        timeout: 120_000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    stdout = out.stdout;
  } catch (err) {
    stdout = String(err.stdout || '');
    assert.ok(err.code === 0 || err.code === 1, `unexpected exit ${err.code}`);
  }
  const jsonChunk = stdout.match(/\{[\s\S]*\}\s*$/)?.[0] || stdout.trim();
  const payload = JSON.parse(jsonChunk);
  assert.equal(typeof payload.ok, 'boolean');
  assert.ok(payload.timings_ms?.total != null);
  assert.ok(payload.timings_ms.total < 115_000);
  assert.ok(
    payload.progress_log || typeof payload.timings_ms?.total === 'number',
    'intake payload should include timings (and progress_log when piped)',
  );
});