/**
 * Bus rail CLI helpers — long text via --text-file without deploy/logs JSON.
 */

import { readFile } from 'node:fs/promises';
import { normalizeStepParams, paramsFromTail, peelArgvFlags } from './mcpOpParams.mjs';

export { normalizeStepParams, paramsFromTail };

const TEXT_FLAGS = [
  { names: ['--text'], assign: (b, v) => { b.text = v; } },
  { names: ['--text-file'], assign: (b, v) => { b.textFile = v; } },
];

export function peelBusTextFlags(tail) {
  const { rest, text, textFile } = peelArgvFlags(tail, TEXT_FLAGS);
  return { rest, text, textFile };
}

export async function resolveBusText(body) {
  if (body.textFile) {
    return readFile(body.textFile, 'utf8');
  }
  if (body.text !== undefined) return body.text;
  return undefined;
}

export async function busActionParamsFromTail(projectId, tail, opts = {}) {
  const textField = opts.textField || 'text';
  const { rest, text, textFile } = peelBusTextFlags(tail);
  const params = paramsFromTail(projectId, rest);
  const resolved = await resolveBusText({ text, textFile });
  if (resolved !== undefined) {
    params[textField] = resolved;
  }
  return params;
}