#!/usr/bin/env node
/**
 * CI: bundled vscode-plugin copies of operator HTTP kernel match cursor-plugin SoT.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const kernel = (rel) =>
  join(root, 'provided_plugins', 'cursor-plugin', 'plugins', 'agentstack', 'lib', 'plugin-kernel', rel);

const PAIRS = [
  ['mcpFetchSignals.mjs', 'provided_plugins/vscode-plugin/bundled/cursor-plugin/plugins/agentstack/lib/plugin-kernel/mcpFetchSignals.mjs'],
  ['mcpExecuteHttp.mjs', 'provided_plugins/vscode-plugin/bundled/cursor-plugin/plugins/agentstack/lib/plugin-kernel/mcpExecuteHttp.mjs'],
];

let ok = true;
for (const [name, copyRel] of PAIRS) {
  const sot = kernel(name);
  const copy = join(root, copyRel);
  let a;
  let b;
  try {
    a = readFileSync(sot, 'utf8');
    b = readFileSync(copy, 'utf8');
  } catch (err) {
    console.error(`kernel sync missing file: ${name} — ${err.message}`);
    ok = false;
    continue;
  }
  if (a !== b) {
    console.error(`kernel drift: ${name} ≠ vscode bundled copy`);
    ok = false;
  }
}
if (!ok) process.exit(1);
console.log('audit-operator-mcp-kernel-sync: OK');