#!/usr/bin/env node
/**
 * Post-deploy operator MCP smoke — profile → wg-revision → wg-loop (compact).
 * Gene: repo.plugins.operator_mcp_cli.gen1
 *
 * API-only backend role: never pass options.async=true on system.ping (or any step)
 * — returns mcp_async_worker_unavailable; smoke uses sync mcp-op only.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const mcpOp = join(dir, 'mcp-op.mjs');

function run(args, label) {
  const r = spawnSync(process.execPath, [mcpOp, ...args], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (r.status !== 0) {
    console.error(`[smoke] FAIL ${label} exit=${r.status}`);
    if (r.stderr) process.stderr.write(r.stderr);
    if (r.stdout) process.stdout.write(r.stdout.slice(0, 2000));
    return false;
  }
  let parsed;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    console.error(`[smoke] FAIL ${label} — non-JSON stdout`);
    return false;
  }
  if (parsed?.ok === false) {
    if (
      label === 'wg-loop' &&
      Array.isArray(parsed.steps) &&
      parsed.steps.some((s) => String(s?.action || '').includes('work_next'))
    ) {
      console.error(`[smoke] WARN ${label} — ok=false but work_next step returned (blocked packet OK)`);
      return true;
    }
    console.error(`[smoke] FAIL ${label} — ok=false`, JSON.stringify(parsed).slice(0, 500));
    return false;
  }
  console.error(`[smoke] OK ${label}`);
  return true;
}

const required = [
  [['profile'], 'profile'],
  [['wg-revision'], 'wg-revision'],
];
let ok = true;
for (const [args, label] of required) {
  if (!run(args, label)) ok = false;
}
if (String(process.env.AGENTSTACK_SMOKE_WG_LOOP || '').trim() === '1') {
  if (!run(['wg-loop'], 'wg-loop')) {
    console.error('[smoke] WARN wg-loop failed — set AGENTSTACK_SMOKE_WG_LOOP=0 to skip');
  }
}
process.exit(ok ? 0 : 1);