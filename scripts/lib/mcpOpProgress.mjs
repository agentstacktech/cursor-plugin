/**
 * Progress lines for long MCP CLI runs — avoid pipe deadlock when stdout/stderr are captured.
 * Gene: repo.plugins.operator_mcp_cli.gen1
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

function progressLogPath() {
  const override = String(process.env.AGENTSTACK_MCP_OP_PROGRESS_FILE || '').trim();
  if (override) return override;
  return join(tmpdir(), 'agentstack-mcp-op-progress.log');
}

function appendProgressFile(line) {
  const path = progressLogPath();
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${line}\n`, 'utf8');
  } catch {
    /* ignore */
  }
}

/**
 * @param {string} line
 * @param {{ mirror?: boolean }} [opts]
 */
export function emitOpProgress(line, _opts = {}) {
  const stamp = new Date().toISOString();
  const text = `${stamp} ${line}`;
  appendProgressFile(text);
  // Piped stdout/stderr (CI / IDE agent capture): writing can deadlock when the pipe buffer fills.
  if (!process.stdout?.isTTY || !process.stderr?.isTTY) {
    return;
  }
  const out = `${line}\n`;
  try {
    process.stderr.write(out);
  } catch {
    /* EPIPE */
  }
}

export function opProgressLogPath() {
  return progressLogPath();
}