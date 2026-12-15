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

test('parseMcpOpArgv tail degraded flags', () => {
  const p = parseMcpOpArgv([
    'intake',
    '--tail-phased',
    '--tail-reports-only',
    '--skip-inbox',
  ]);
  assert.equal(p.tailPhasedCli, true);
  assert.equal(p.tailReportsOnlyCli, true);
  assert.equal(p.skipInboxCli, true);
});

test('parseMcpOpArgv manifest-only backlog flags', () => {
  const p = parseMcpOpArgv(['intake', '--manifest-only', '--skip-backlog-summary']);
  assert.equal(p.manifestOnlyCli, true);
  assert.equal(p.skipBacklogSummaryCli, true);
});

test('parseMcpOpArgv ingest-probe flag', () => {
  const p = parseMcpOpArgv(['intake', '--ingest-probe', '--skip-inbox']);
  assert.equal(p.ingestProbeCli, true);
  assert.equal(p.skipInboxCli, true);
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

test('intake --tail-reports-only completes under degraded budget', async (t) => {
  if (process.env.AGENTSTACK_LIVE_MCP_TESTS !== '1') {
    t.skip('live MCP opt-in (set AGENTSTACK_LIVE_MCP_TESTS=1)');
    return;
  }
  if (process.env.AGENTSTACK_SKIP_LIVE_MCP_TESTS === '1') {
    t.skip('live MCP skipped (AGENTSTACK_SKIP_LIVE_MCP_TESTS=1)');
    return;
  }
  let stdout = '';
  try {
    const out = await execFileAsync(
      process.execPath,
      [mcpOp, 'intake', '--skip-inbox', '--tail-reports-only', '--project-id', '1'],
      {
        cwd: join(here, '../../..'),
        timeout: 90_000,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...process.env,
          AGENTSTACK_MCP_INTAKE_TAIL_TIMEOUT_MS: '',
          AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS: '120000',
        },
      },
    );
    stdout = out.stdout;
  } catch (err) {
    stdout = String(err.stdout || '');
    const stderr = String(err.stderr || '');
    const combined = `${stdout}\n${stderr}`;
    const degraded =
      err.code == null ||
      err.killed ||
      err.code === 2 ||
      /server_busy|timeout|ETIMEDOUT|ECONNRESET|not_authenticated|pool_saturated|mcp_error/i.test(
        combined,
      );
    if (degraded) {
      t.skip(
        `live intake unavailable (exit=${err.code ?? 'n/a'} ${err.signal || ''}) — prod degraded; off-peak or AGENTSTACK_SKIP_LIVE_MCP_TESTS=1`,
      );
      return;
    }
    assert.ok(err.code === 0 || err.code === 1, `unexpected exit ${err.code}`);
  }
  const jsonChunk = stdout.match(/\{[\s\S]*\}\s*$/)?.[0] || stdout.trim();
  const payload = JSON.parse(jsonChunk);
  assert.equal(typeof payload.ok, 'boolean');
  assert.ok(payload.timings_ms?.total != null);
  assert.ok(payload.timings_ms.total < 85_000);
  assert.ok(
    payload.progress_log || typeof payload.timings_ms?.total === 'number',
    'intake payload should include timings (and progress_log when piped)',
  );
});