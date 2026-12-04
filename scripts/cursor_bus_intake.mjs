#!/usr/bin/env node
/**
 * Operator bus intake — conversations + backlog + work_next → docs/_generated/bus_intake_latest.json.
 * Requires Device Code Bearer in ~/.cursor/mcp.json (same as mcp-execute.mjs).
 *
 * Implementation delegates to phased intake (lib/mcpIntakePhased.mjs) — do not use one monolithic batch.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  phaseLog,
  runPhasedIntake,
  setIntakeStdoutMirror,
} from './lib/mcpIntakePhased.mjs';
import { parseMcpOpArgv } from './lib/mcpOpArgv.mjs';
import { printIntakeResult } from './lib/mcpOpIntakeEmit.mjs';
import { emitOpProgress, opProgressLogPath } from './lib/mcpOpProgress.mjs';

export { batchCompleted } from './lib/mcpIntakeContract.mjs';

async function main() {
  emitOpProgress('[cursor_bus_intake] start');
  const parsed = parseMcpOpArgv(['intake', ...process.argv.slice(2)]);
  if (parsed.help) {
    console.log('Usage: cursor_bus_intake.mjs [--out=PATH] [--project-id=N] [--skip-inbox] [--break-lock]');
    return;
  }
  setIntakeStdoutMirror(true);
  phaseLog(`cursor_bus_intake (progress file: ${opProgressLogPath()})`);
  if (parsed.skipInboxCli) {
    process.env.AGENTSTACK_MCP_INTAKE_SKIP_INBOX = '1';
  }
  const result = await runPhasedIntake(parsed.projectId, {
    writeArtifact: true,
    out: parsed.out,
    full: parsed.full,
    breakLock: parsed.breakLockCli,
  });
  printIntakeResult(result);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    if (err?.code === 'EINTAKELOCK') {
      console.error(String(err?.message || err));
      process.exit(2);
    }
    console.error(err);
    process.exit(1);
  });
}