#!/usr/bin/env node
/** Full WG backlog cross-audit intake (`AGENTSTACK_MCP_INTAKE_FULL_BACKLOG=1`). */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const op = path.join(dir, 'mcp-op.mjs');
process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG = '1';
const r = spawnSync(process.execPath, [op, 'intake', '--write-artifact'], {
  stdio: 'inherit',
  env: process.env,
});
process.exit(r.status ?? 1);