#!/usr/bin/env node
/**
 * CI: bundled vscode-plugin copies of operator HTTP kernel match cursor-plugin SoT.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const kernel = (rel) =>
  join(root, 'provided_plugins', 'cursor-plugin', 'plugins', 'agentstack', 'lib', 'plugin-kernel', rel);

const PAIRS = [
  ['mcpExecuteHttp.mjs', 'provided_plugins/vscode-plugin/bundled/cursor-plugin/plugins/agentstack/lib/plugin-kernel/mcpExecuteHttp.mjs'],
  ['mcpTransportPolicy.mjs', 'provided_plugins/vscode-plugin/bundled/cursor-plugin/plugins/agentstack/lib/plugin-kernel/mcpTransportPolicy.mjs'],
  ['mcpSurfaceProbe.mjs', 'provided_plugins/vscode-plugin/bundled/cursor-plugin/plugins/agentstack/lib/plugin-kernel/mcpSurfaceProbe.mjs'],
];
const SUPPORT_PAIRS = [
  [
    'mcpOperatorSession.mjs',
    join(root, 'provided_plugins', 'cursor-plugin', 'scripts', 'lib', 'mcpOperatorSession.mjs'),
    join(root, 'provided_plugins', 'vscode-plugin', 'bundled', 'cursor-plugin', 'scripts', 'lib', 'mcpOperatorSession.mjs'),
  ],
  [
    'mcpHeavyActionsSnapshot.mjs',
    join(root, 'provided_plugins', 'cursor-plugin', 'scripts', 'lib', 'mcpHeavyActionsSnapshot.mjs'),
    join(root, 'provided_plugins', 'vscode-plugin', 'bundled', 'cursor-plugin', 'scripts', 'lib', 'mcpHeavyActionsSnapshot.mjs'),
  ],
  [
    'mcpHeavyActions.snapshot.json',
    join(root, 'provided_plugins', 'cursor-plugin', 'scripts', 'lib', 'mcpHeavyActions.snapshot.json'),
    join(root, 'provided_plugins', 'vscode-plugin', 'bundled', 'cursor-plugin', 'scripts', 'lib', 'mcpHeavyActions.snapshot.json'),
  ],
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
for (const [name, sot, copy] of SUPPORT_PAIRS) {
  let a;
  let b;
  try {
    a = readFileSync(sot, 'utf8');
    b = readFileSync(copy, 'utf8');
  } catch (err) {
    console.error(`support mirror missing file: ${name} — ${err.message}`);
    ok = false;
    continue;
  }
  if (a !== b) {
    console.error(`support mirror drift: ${name}`);
    ok = false;
  }
}
try {
  await import(pathToFileURL(join(
    root,
    'provided_plugins',
    'vscode-plugin',
    'bundled',
    'cursor-plugin',
    'scripts',
    'lib',
    'mcpOperatorSession.mjs',
  )).href);
} catch (err) {
  console.error(`bundled operator session import failed: ${err.message}`);
  ok = false;
}
if (!ok) process.exit(1);
console.log('audit-operator-mcp-kernel-sync: OK');
