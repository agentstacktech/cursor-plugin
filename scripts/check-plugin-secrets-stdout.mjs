#!/usr/bin/env node
/** Fail if plugin scripts echo full bearer tokens (ecosystem ultra 1.8). */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const BAD = [
  /console\.log\([^)]*access_token[^)]*\)/i,
  /Bearer\s+[A-Za-z0-9_-]{20,}/,
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === 'node_modules') continue;
      walk(p, out);
    } else if (name.endsWith('.mjs') || name.endsWith('.js')) {
      out.push(p);
    }
  }
  return out;
}

const hits = [];
for (const file of walk(join(ROOT, 'scripts'))) {
  const text = readFileSync(file, 'utf8');
  for (const rx of BAD) {
    if (rx.test(text) && !text.includes('slice(0, 8)')) {
      hits.push(`${file}: ${rx}`);
    }
  }
}

if (hits.length) {
  console.error('audit:plugin-secrets-in-stdout FAILED\n' + hits.join('\n'));
  process.exit(1);
}
console.log('audit:plugin-secrets-in-stdout OK');