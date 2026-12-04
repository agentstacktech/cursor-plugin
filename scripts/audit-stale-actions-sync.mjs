#!/usr/bin/env node
/**
 * CI: stale-actions.mjs copies must match cursor-plugin SoT.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const sot = join(
  root,
  'provided_plugins',
  'cursor-plugin',
  'scripts',
  'lib',
  'stale-actions.mjs',
);
const copies = [
  join(root, 'provided_plugins', 'scripts', 'lib', 'stale-actions.mjs'),
  join(root, 'provided_plugins', 'vscode-plugin', 'scripts', 'lib', 'stale-actions.mjs'),
  join(
    root,
    'provided_plugins',
    'vscode-plugin',
    'bundled',
    'cursor-plugin',
    'scripts',
    'lib',
    'stale-actions.mjs',
  ),
];

const source = readFileSync(sot, 'utf8');
let ok = true;
for (const path of copies) {
  let body;
  try {
    body = readFileSync(path, 'utf8');
  } catch {
    console.error(`missing copy: ${path}`);
    ok = false;
    continue;
  }
  if (body !== source) {
    console.error(`stale-actions drift: ${path}`);
    ok = false;
  }
}
if (!ok) process.exit(1);
console.error('audit:stale-actions-sync OK');