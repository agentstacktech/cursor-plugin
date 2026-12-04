#!/usr/bin/env node
/**
 * @deprecated Use: node mcp-op.mjs repair-plan node_id=…
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const nodeId = process.argv[2] || 'rpt-rpt_c934bb80bb3443b9';
const r = spawnSync(
  process.execPath,
  [join(dir, 'mcp-op.mjs'), 'repair-plan', `node_id=${nodeId}`],
  { encoding: 'utf8', stdio: 'inherit' },
);
process.exit(r.status ?? 1);