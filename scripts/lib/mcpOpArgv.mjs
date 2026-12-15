/**
 * mcp-op argv scan — every flag branch must advance `i` (regression: infinite loop on --skip-inbox).
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const _libDir = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MCP_INTAKE_ARTIFACT = join(
  _libDir,
  '..',
  '..',
  '..',
  '..',
  'docs',
  '_generated',
  'bus_intake_latest.json',
);

/**
 * @param {string[]} argv raw process.argv slice (after node script)
 * @param {{ onStepChunk?: (chunk: string[]) => void }} [hooks]
 */
export function parseMcpOpArgv(argv, hooks = {}) {
  let projectId = 1;
  let full = false;
  let writeArtifact = false;
  let skipInboxCli = false;
  let tailPhasedCli = false;
  let tailReportsOnlyCli = false;
  let breakLockCli = false;
  let manifestOnlyCli = false;
  let skipBacklogSummaryCli = false;
  let ingestProbeCli = false;
  let throughSafeCycle = 'gates';
  let allowPromote = false;
  let resumeFile;
  let out = DEFAULT_MCP_INTAKE_ARTIFACT;
  const steps = [];
  const rest = [];
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (a === '--project-id' && argv[i + 1]) {
      projectId = Number(argv[i + 1]);
      i += 2;
      continue;
    }
    if (a.startsWith('--project-id=')) {
      projectId = Number(a.split('=')[1]);
      i += 1;
      continue;
    }
    if (a === '--full') {
      full = true;
      i += 1;
      continue;
    }
    if (a === '--write-artifact') {
      writeArtifact = true;
      i += 1;
      continue;
    }
    if (a === '--skip-inbox') {
      skipInboxCli = true;
      i += 1;
      continue;
    }
    if (a === '--tail-phased') {
      tailPhasedCli = true;
      i += 1;
      continue;
    }
    if (a === '--tail-reports-only') {
      tailReportsOnlyCli = true;
      i += 1;
      continue;
    }
    if (a === '--break-lock') {
      breakLockCli = true;
      i += 1;
      continue;
    }
    if (a === '--manifest-only') {
      manifestOnlyCli = true;
      i += 1;
      continue;
    }
    if (a === '--skip-backlog-summary') {
      skipBacklogSummaryCli = true;
      i += 1;
      continue;
    }
    if (a === '--ingest-probe') {
      ingestProbeCli = true;
      i += 1;
      continue;
    }
    if (a === '--promote') {
      allowPromote = true;
      i += 1;
      continue;
    }
    if (a.startsWith('--through=')) {
      throughSafeCycle = a.split('=')[1] || 'gates';
      i += 1;
      continue;
    }
    if (a.startsWith('--file=')) {
      resumeFile = a.split('=').slice(1).join('=');
      i += 1;
      continue;
    }
    if (a.startsWith('--out=')) {
      out = a.split('=').slice(1).join('=');
      i += 1;
      continue;
    }
    if (a === '--step') {
      const chunk = [];
      i += 1;
      while (i < argv.length && !argv[i].startsWith('--')) {
        chunk.push(argv[i++]);
      }
      hooks.onStepChunk?.(chunk);
      continue;
    }
    if (a === '--help' || a === '-h') return { help: true };
    rest.push(a);
    i += 1;
  }
  const command = rest[0];
  const tail = rest.slice(1);
  return {
    projectId,
    full,
    writeArtifact,
    skipInboxCli,
    tailPhasedCli,
    tailReportsOnlyCli,
    breakLockCli,
    manifestOnlyCli,
    skipBacklogSummaryCli,
    ingestProbeCli,
    throughSafeCycle,
    allowPromote,
    resumeFile,
    out,
    command,
    tail,
    steps,
    help: false,
  };
}