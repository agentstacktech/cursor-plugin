#!/usr/bin/env node
/**
 * Operator bus intake — conversations + backlog + work_next → docs/_generated/bus_intake_latest.json pattern.
 * Requires Device Code Bearer in ~/.cursor/mcp.json (same as mcp-execute.mjs).
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { agentstackAuthHeaders, describeAgentstackAuthGate } from '../plugins/agentstack/lib/plugin-kernel/mcpConfig.mjs';
import { postAgentstackExecute, resolveMcpBaseUrl } from '../plugins/agentstack/lib/plugin-kernel/mcpExecuteHttp.mjs';

const MCP_PATH = join(homedir(), '.cursor', 'mcp.json');
const __dir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = join(__dir, '..', '..', '..', 'docs', '_generated', 'bus_intake_latest.json');
const INTAKE_ACTION = 'bots.bus.inbox_operator_intake';
const OPERATOR_HANDLES = ['cursor-ops', 'cursor-deploy'];

function responseSteps(response) {
  if (Array.isArray(response?.steps)) return response.steps;
  if (Array.isArray(response?.data?.steps)) return response.data.steps;
  return [];
}

function inboxActionNotFound(response) {
  const inboxStep = responseSteps(response).find((step) => step?.id === 'inbox');
  if (!inboxStep || inboxStep.action !== INTAKE_ACTION) return false;
  const code = inboxStep.error_code || response?.failed_step_error_code || response?.error_code;
  const action = response?.failed_step_action || inboxStep.action;
  return code === 'action_not_found' && action === INTAKE_ACTION;
}

export function batchCompleted(response) {
  if (!response || response.ok === false || response.success === false || response.partial_success === true) {
    return false;
  }
  const steps = responseSteps(response);
  if (steps.length === 0 || !steps.every((step) => step?.status === 'success')) return false;
  const inboxStep = steps.find((step) => step?.id === 'inbox' && step?.action === INTAKE_ACTION);
  if (!inboxStep) return false;
  const result = inboxStep.result;
  const payload = result?.data && typeof result.data === 'object' ? result.data : result;
  if (!payload || typeof payload !== 'object') return false;
  if (typeof payload.poll_status === 'string') {
    return payload.poll_status === 'complete' && payload.unacked_inbound_count_complete === true;
  }

  // Legacy payloads may omit poll_status, but they are complete only when each
  // mailbox explicitly reports an authoritative count. Unknown counts fail closed.
  const rows = payload.by_handle;
  return Array.isArray(rows)
    && rows.length > 0
    && rows.every((row) => row?.ok === true && row?.unacked_count_complete === true);
}

async function main() {
  const outArg = process.argv.find((a) => a.startsWith('--out='));
  const out = outArg ? outArg.split('=').slice(1).join('=') : DEFAULT_OUT;
  const pid = Number(process.argv.find((a) => a.startsWith('--project-id='))?.split('=')[1] || 1);
  let cfg;
  try {
    cfg = JSON.parse(await readFile(MCP_PATH, 'utf8'));
  } catch {
    console.error('No ~/.cursor/mcp.json — /agentstack-authorize or plugin Connect');
    process.exit(1);
  }
  const gate = describeAgentstackAuthGate(cfg);
  const headers = agentstackAuthHeaders(cfg);
  if (gate.kind !== 'ok' || !headers) {
    console.error('MCP auth not ready');
    process.exit(1);
  }
  const baseUrl = resolveMcpBaseUrl(cfg);
  const batch = {
    context: { project_id: pid },
    steps: [
      { id: 'whoami', action: 'bots.bus.whoami', params: { project_id: pid } },
      {
        id: 'inbox',
        action: 'bots.bus.inbox_operator_intake',
        params: {
          project_id: pid,
          reply_for_scope: 'pending',
          include_messages: true,
          limit: 15,
          messages_limit: 10,
        },
      },
      {
        id: 'plan',
        action: 'agents.plan_get',
        params: { project_id: pid, detail: 'compact', limit: 1 },
      },
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        params: { project_id: pid, limit: 200 },
      },
      {
        id: 'wg',
        action: 'agents.work_next',
        params: {
          project_id: pid,
          detail: 'compact',
          include_execution_eligibility: true,
          expand: ['orphan_backlog_top3'],
        },
      },
    ],
  };
  const raw = await postAgentstackExecute(baseUrl, headers, batch);
  let fallbackExecute;
  let fallbackError;
  if (inboxActionNotFound(raw)) {
    const fallbackBatch = {
      context: { project_id: pid },
      steps: [
        ...OPERATOR_HANDLES.map((handle) => ({
          id: `inbox-${handle}`,
          action: 'bots.bus.inbox',
          params: {
            project_id: pid,
            handle,
            reply_for: handle,
            reply_for_scope: 'pending',
            include_messages: true,
            limit: 15,
            messages_limit: 10,
          },
        })),
        {
          id: 'plan',
          action: 'agents.plan_get',
          params: { project_id: pid, detail: 'compact', limit: 1 },
        },
        {
          id: 'reports',
          action: 'diagnostics.reports.backlog_summary',
          params: { project_id: pid, limit: 200 },
        },
        {
          id: 'wg',
          action: 'agents.work_next',
          params: {
            project_id: pid,
            detail: 'compact',
            include_execution_eligibility: true,
            expand: ['orphan_backlog_top3'],
          },
        },
      ],
    };
    try {
      fallbackExecute = await postAgentstackExecute(baseUrl, headers, fallbackBatch);
    } catch (err) {
      fallbackError = err instanceof Error ? err.message : String(err);
    }
  }
  const collectionOk = fallbackExecute ? batchCompleted(fallbackExecute) : batchCompleted(raw);
  const payload = {
    polled_at: new Date().toISOString(),
    project_id: pid,
    ok: collectionOk,
    intake_fallback: fallbackExecute
      ? { reason: 'action_not_found', handles: OPERATOR_HANDLES }
      : undefined,
    intake_fallback_error: fallbackError,
    handle_bind_checklist: [
      'bots.bus.handle.set binds slug to this MCP key — use handle=cursor-deploy in params',
      '@gpt REPORT traffic → reply_target cursor-ops (agentbus:cursor-ops); ack with handle=cursor-deploy',
      'Do not use bots.bus.inbox with only cursor-deploy on Phase 0',
    ],
    execute: raw,
    fallback_execute: fallbackExecute,
  };
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ok: collectionOk, out }, null, 2));
  if (!collectionOk) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
