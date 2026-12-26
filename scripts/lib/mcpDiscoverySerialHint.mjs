/**
 * Session hint when operators spam serial single-step discovery.list executes (log 072140).
 * Batch fanout is guarded separately; this targets repeated HTTP batches with one list each.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const STATE_PATH = join(homedir(), '.cursor', 'agentstack-mcp-serial-hints.json');
const WINDOW_MS = 5 * 60 * 1000;
const THRESHOLD = 3;

function loadState() {
  try {
    const raw = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function saveState(state) {
  try {
    mkdirSync(join(homedir(), '.cursor'), { recursive: true });
    writeFileSync(STATE_PATH, JSON.stringify(state));
  } catch {
    /* best-effort */
  }
}

function stepAction(step) {
  if (!step || typeof step !== 'object') return '';
  return String(step.action || step.tool || '').trim();
}

/** @param {unknown[]} steps */
export function warnIfSerialDiscoveryList(steps) {
  if (!Array.isArray(steps) || steps.length !== 1) return;
  if (stepAction(steps[0]) !== 'discovery.list') return;
  const now = Date.now();
  const state = loadState();
  const prev = Array.isArray(state.discovery_list_timestamps)
    ? state.discovery_list_timestamps
    : [];
  const recent = prev.filter((t) => typeof t === 'number' && now - t < WINDOW_MS);
  recent.push(now);
  saveState({ discovery_list_timestamps: recent });
  if (recent.length < THRESHOLD) return;
  console.error(
    `Hint: ${recent.length} serial discovery.list executes within ${Math.round(WINDOW_MS / 60000)}m — prefer discovery.summary once, then at most 1–2 scoped discovery.list (domain=, limit=); wide matrices: context.loop_mode=audit.`,
  );
}