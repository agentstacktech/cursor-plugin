/**
 * Batch bots.bus.ack from Phase 0 inbox ack_targets (one MCP round trip per conversation chunk).
 */

import { readFileSync } from 'node:fs';
import { INTAKE_ARTIFACT_PATH } from './mcpIntakeArtifact.mjs';
import { stepResultData } from './mcpCompactSummary.mjs';
import { responseSteps } from './mcpIntakePhased.mjs';
import { runSequentialBatch, singleActionBatch } from './mcpOpBatch.mjs';
import { busNotifyTimeoutMs } from './mcpOpTimeout.mjs';

const ACK_CHUNK = 50;

function normalizeTarget(row) {
  if (!row || typeof row !== 'object') return null;
  const conversation_id = String(row.conversation_id || '').trim();
  const message_id = String(row.message_id || '').trim();
  const handle = String(row.handle || row.speaker || '').trim();
  if (!conversation_id || !message_id) return null;
  return { conversation_id, message_id, handle };
}

function inboxAckTargetsFromSteps(steps) {
  const inbox = (steps || []).find(
    (s) => s.id === 'inbox' || s.action === 'bots.bus.inbox_operator_intake',
  );
  if (!inbox) return [];
  const data =
    stepResultData(inbox?.result) ?? inbox?.result?.data ?? inbox?.data;
  if (!data || !Array.isArray(data.ack_targets)) return [];
  return data.ack_targets.map(normalizeTarget).filter(Boolean);
}

export function ackTargetsFromIntakePayload(payload) {
  const direct = inboxAckTargetsFromSteps(responseSteps(payload));
  if (direct.length) return direct;
  if (payload?.execute) {
    return inboxAckTargetsFromSteps(responseSteps(payload.execute));
  }
  return [];
}

export function readAckTargetsFromArtifact(artifactPath = INTAKE_ARTIFACT_PATH) {
  const raw = JSON.parse(readFileSync(artifactPath, 'utf8'));
  const targets = ackTargetsFromIntakePayload(raw);
  return { raw, targets };
}

export function buildAckBatchesFromTargets(targets, { chunkSize = ACK_CHUNK } = {}) {
  const cap = Math.max(1, Math.min(Number(chunkSize) || ACK_CHUNK, ACK_CHUNK));
  const groups = new Map();
  for (const t of targets || []) {
    const row = normalizeTarget(t);
    if (!row) continue;
    const key = `${row.conversation_id}\0${row.handle}`;
    const list = groups.get(key) ?? [];
    list.push(row.message_id);
    groups.set(key, list);
  }
  const batches = [];
  for (const [key, ids] of groups) {
    const [conversation_id, handle] = key.split('\0');
    const unique = [];
    const seen = new Set();
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      unique.push(id);
    }
    for (let i = 0; i < unique.length; i += cap) {
      const slice = unique.slice(i, i + cap);
      const params = {
        conversation_id,
        handle: handle || undefined,
        source_agent_id: handle || undefined,
      };
      if (slice.length === 1) {
        params.message_id = slice[0];
      } else {
        params.message_ids = slice;
      }
      batches.push({
        id: `ack-${conversation_id}-${i}`,
        action: 'bots.bus.ack',
        params,
        label: `mcp-op ack-intake (${slice.length})`,
      });
    }
  }
  return batches;
}

export async function runAckIntakeFromArtifact(projectId, opts = {}) {
  const artifactPath = opts.artifactPath || INTAKE_ARTIFACT_PATH;
  const { targets } = readAckTargetsFromArtifact(artifactPath);
  const steps = buildAckBatchesFromTargets(targets, opts);
  if (opts.dryRun) {
    return { ok: true, dry_run: true, target_count: targets.length, steps };
  }
  if (!steps.length) {
    return { ok: true, acked_batches: 0, target_count: 0, steps: [] };
  }
  const pid = Number(projectId) || 1;
  const batch = {
    context: { project_id: pid },
    options: {
      execution_intent: 'direct',
      operator_trace: 'mcp-op ack-intake',
      continueOnError: true,
    },
    steps: steps.map((s) => ({
      id: s.id,
      action: s.action,
      params: { ...s.params, project_id: pid },
    })),
  };
  const stepTimeout = busNotifyTimeoutMs();
  const { compact } = await runSequentialBatch(batch, {
    full: Boolean(opts.full),
    timeoutMsForStep: () => stepTimeout,
    onStep: (step) => opts.onStep?.(step),
  });
  return {
    ok: compact?.ok !== false,
    target_count: targets.length,
    acked_batches: steps.length,
    compact,
  };
}

/** Smoke helper — build params for one ack without HTTP. */
export function ackParamsForTargets(targets) {
  return buildAckBatchesFromTargets(targets).map((s) => s.params);
}