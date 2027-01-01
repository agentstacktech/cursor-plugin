#!/usr/bin/env node
/**
 * Run agentstack.execute using Bearer from ~/.cursor/mcp.json (Device Code / PAT).
 * Use when plugin-agentstack-* MCP is unsigned but hooks already authorized user-agentstack.
 *
 * Usage:
 *   node scripts/mcp-execute.mjs auth.get_profile
 *   node scripts/mcp-execute.mjs --project-id 1 agents.plan_get
 *   node scripts/mcp-execute.mjs --file batch.json
 *   echo '{"steps":[...]}' | node scripts/mcp-execute.mjs
 */
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import {
  agentstackAuthHeaders,
  describeAgentstackAuthGate,
  describeAgentstackMcpAuth,
  formatAgentstackStatusCard,
} from '../plugins/agentstack/lib/plugin-kernel/mcpConfig.mjs';
import { readHookStdinJson } from '../plugins/agentstack/lib/plugin-kernel/hookStdin.mjs';
import { resolveMcpBaseUrl } from '../plugins/agentstack/lib/plugin-kernel/mcpExecuteHttp.mjs';
import { compactExecuteSummary } from './lib/mcpCompactSummary.mjs';
import { normalizeSingleExecuteEnvelope } from './lib/mcpNormalizeWire.mjs';
import { normalizeStepParams } from './lib/mcpOpParams.mjs';
import { batchTimeoutMs } from './lib/mcpOpTimeout.mjs';
import { executeBatch } from './lib/mcpOperatorSession.mjs';
import {
  HOSTING_GREP_CAP,
  HOSTING_PATCH_CAP,
  HOSTING_PUT_CAP,
  splitHostingGrepSteps,
  splitHostingPatchSteps,
  splitHostingPutSteps,
  splitHubTenantBatch,
} from './lib/mcpOpBatchSplit.mjs';
import { warnIfSerialDiscoveryList } from './lib/mcpDiscoverySerialHint.mjs';

const MCP_PATH = join(homedir(), '.cursor', 'mcp.json');
const _SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const _HUB_ACTIONS_JSON = join(
  _SCRIPT_DIR,
  '..',
  '..',
  '..',
  'shared',
  'fixtures',
  'mcp_ecosystem_hub_actions.v1.json',
);
const _CROSS_PROJECT_READ_JSON = join(
  _SCRIPT_DIR,
  '..',
  '..',
  '..',
  'shared',
  'fixtures',
  'mcp_cross_project_read_actions.v1.json',
);
const _DIAG_ACTIONS_JSON = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'shared',
  'fixtures',
  'mcp_platform_diagnostics_actions.v1.json',
);

function loadEcosystemHubActions() {
  try {
    const raw = JSON.parse(readFileSync(_HUB_ACTIONS_JSON, 'utf8'));
    return new Set(Array.isArray(raw.actions) ? raw.actions : []);
  } catch {
    return new Set(['bots.bus.deliver', 'bots.bus.send', 'bots.bus.whoami']);
  }
}

function loadPlatformDiagnosticsActions() {
  try {
    const raw = JSON.parse(readFileSync(_DIAG_ACTIONS_JSON, 'utf8'));
    return new Set(Array.isArray(raw.actions) ? raw.actions : []);
  } catch {
    return new Set(['diagnostics.report_update', 'diagnostics.report_get']);
  }
}

function loadCrossProjectReadActions() {
  try {
    const raw = JSON.parse(readFileSync(_CROSS_PROJECT_READ_JSON, 'utf8'));
    return new Set(Array.isArray(raw.actions) ? raw.actions : []);
  } catch {
    return new Set([
      'permissions.effective',
      'buffs.get_effective_limits',
      'projects.get_data',
      'rbac.check_permission',
    ]);
  }
}

function usage() {
  console.error(`Usage:
  node scripts/mcp-execute.mjs <action> [key=value ...] [--params JSON]
  node scripts/mcp-execute.mjs <action> [--json JSON]  (alias for --params)
  node scripts/mcp-execute.mjs --project-id <pid> <action> [key=value ...] [--params JSON | --params @file.json | --params-file path]
  node scripts/mcp-execute.mjs --project-id 1 --execution-intent direct --focus-node-id <id> agents.plan_claim --params '{...}'
  node scripts/mcp-execute.mjs --file batch.json
  cat batch.json | node scripts/mcp-execute.mjs

  --compact   Token-saving step summaries (single-action or batch)
  --split-hosting-puts  Split sync batches with >4 hosting.workspace.file.put into sequential executes
  --no-auto-split       Disable hub+tenant scope auto-split
  --help      Auth gate summary from ~/.cursor/mcp.json (exit 0).`);
}

function printAuthHelpAndExit(cfg) {
  const gate = describeAgentstackAuthGate(cfg);
  const claims = describeAgentstackMcpAuth(cfg);
  console.log(
    formatAgentstackStatusCard({
      gateKind: gate.kind,
      additionalContext: gate.additionalContext,
      auth: claims,
    }),
  );
  process.exit(gate.kind === 'ok' ? 0 : 1);
}

/** File bodies and ids stay strings. `{` in content is JSON text, not an object param. */
const STRING_CLI_PARAM_KEYS = new Set([
  'content',
  'unified_diff',
  'find',
  'replace',
  'path',
  'bucket_id',
  'bucket_name',
  'source_url',
  'expected_sha256',
  'message',
  'why',
  'text',
  'reply_target',
  'conversation_id',
  'handle',
  'speaker',
  'source_agent_id',
  'idempotency_key',
  // Opaque storage ids (leading zeros) — must not pass through numeric CLI coercion.
  'file_id',
  'storage_file_id',
  'host_file_id',
  'asset_id',
  'attachment_file_id',
  'report_id',
  'report_ids',
]);

function coerceCliParamValue(raw, key = '') {
  // JSON --params already parsed arrays/objects. String(array) would join ids
  // with commas and break diagnostics.reports.batch_get.
  if (raw == null || Array.isArray(raw) || typeof raw === 'object') return raw;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (STRING_CLI_PARAM_KEYS.has(String(key))) return String(raw);
    return Number.isFinite(raw) ? raw : String(raw);
  }
  const asString = String(raw);
  if (STRING_CLI_PARAM_KEYS.has(String(key))) return asString;
  const v = asString.trim();
  if (
    (v.startsWith('{') && v.endsWith('}')) ||
    (v.startsWith('[') && v.endsWith(']'))
  ) {
    try {
      return JSON.parse(v);
    } catch {
      /* fall through */
    }
  }
  if (/^-?\d+$/.test(v)) {
    const n = Number(v);
    if (Number.isSafeInteger(n)) return n;
  }
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return v;
}

/** `agents.plan_get node_id=pl-abc detail=compact` — merges with --params JSON. */
function paramsTokenIndex(rest) {
  if (!Array.isArray(rest)) return -1;
  const paramsIdx = rest.indexOf('--params');
  const jsonIdx = rest.indexOf('--json');
  if (paramsIdx >= 0) return paramsIdx;
  return jsonIdx;
}

function parseKeyValueRestParams(rest, { paramsIdx = -1 } = {}) {
  const out = {};
  if (!Array.isArray(rest)) return out;
  let i = 0;
  while (i < rest.length) {
    const t = rest[i];
    if (t === '--params' || t === '--json') {
      i += 2;
      continue;
    }
    if (typeof t !== 'string' || t.startsWith('--')) {
      i += 1;
      continue;
    }
    if (paramsIdx >= 0 && i === paramsIdx) {
      i += 1;
      continue;
    }
    const eq = t.indexOf('=');
    if (eq <= 0) {
      i += 1;
      continue;
    }
    const key = t.slice(0, eq).trim();
    if (!key) {
      i += 1;
      continue;
    }
    let val = coerceCliParamValue(t.slice(eq + 1), key);
    if (
      (key === 'report_ids' ||
        key === 'archive_ids' ||
        key === 'node_ids' ||
        key === 'message_ids') &&
      typeof val === 'string'
    ) {
      val = val
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    out[key] = val;
    i += 1;
  }
  return out;
}

async function parseParamsArg(rest, paramsIdx) {
  if (paramsIdx < 0 || !rest[paramsIdx + 1]) {
    return {};
  }
  const token = rest[paramsIdx + 1];
  if (token === '@-' || token === '-') {
    const piped = await readHookStdinJson({ timeoutMs: 2000 });
    if (piped && typeof piped === 'object') {
      return piped;
    }
    throw new Error('Expected JSON on stdin for --params @-');
  }
  if (token.startsWith('@')) {
    const p = token.slice(1);
    return JSON.parse(await readFile(p, 'utf8'));
  }
  return JSON.parse(token);
}

function parseArgs(argv) {
  let projectId;
  let file;
  let executionIntent;
  let focusNodeId;
  let planExecuteMode;
  let paramsFile;
  let compact;
  let batchAsync;
  let idempotencyKey;
  let instructionHash;
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--compact') {
      compact = true;
      continue;
    }
    if (a === '--async') {
      batchAsync = true;
      continue;
    }
    if (a.startsWith('--idempotency-key=')) {
      idempotencyKey = a.slice('--idempotency-key='.length);
      continue;
    }
    if (a === '--idempotency-key' && argv[i + 1]) {
      idempotencyKey = String(argv[++i]);
      continue;
    }
    if (a.startsWith('--instruction-hash=')) {
      instructionHash = a.slice('--instruction-hash='.length);
      continue;
    }
    if (a === '--project-id' && argv[i + 1]) {
      projectId = Number(argv[++i]);
      continue;
    }
    if (a === '--file' && argv[i + 1]) {
      file = argv[++i];
      continue;
    }
    if (a === '--execution-intent' && argv[i + 1]) {
      executionIntent = String(argv[++i]);
      continue;
    }
    if (a === '--focus-node-id' && argv[i + 1]) {
      focusNodeId = String(argv[++i]);
      continue;
    }
    if (a === '--plan-execute-mode') {
      planExecuteMode = true;
      continue;
    }
    if (a === '--force-scope' || a === '--no-auto-split' || a === '--split-hosting-puts') {
      continue;
    }
    if (a === '--params-file' && argv[i + 1]) {
      paramsFile = argv[++i];
      continue;
    }
    if (a === '--help' || a === '-h') return { help: true };
    rest.push(a);
  }
  return {
    projectId,
    file,
    executionIntent,
    focusNodeId,
    planExecuteMode,
    paramsFile,
    compact,
    batchAsync,
    idempotencyKey,
    instructionHash,
    rest,
    help: false,
  };
}

function applyBatchTransportOptions(batch, { batchAsync, idempotencyKey, instructionHash }) {
  batch.options = batch.options && typeof batch.options === 'object' ? batch.options : {};
  if (batchAsync) batch.options.async = true;
  if (idempotencyKey) batch.options.idempotency_key = idempotencyKey;
  if (instructionHash) batch.options.instruction_hash = instructionHash;
  return batch;
}

/** Sole HTTP path. `executeBatch` coalesces, anchors, and posts. */
async function postOperatorBatch(part) {
  return executeBatch(part, { timeoutMs: batchTimeoutMs(part) });
}

async function loadBatch({
  projectId,
  file,
  rest,
  executionIntent,
  focusNodeId,
  planExecuteMode,
  paramsFile,
}) {
  if (file) {
    const batch = JSON.parse(await readFile(file, 'utf8'));
    batch.options = batch.options && typeof batch.options === 'object' ? batch.options : {};
    if (executionIntent) {
      batch.options.execution_intent = executionIntent;
    }
    if (focusNodeId) {
      batch.options.focus_node_id = focusNodeId;
    }
    if (planExecuteMode) {
      batch.options.plan_execute_mode = true;
    }
    return batch;
  }
  const piped = await readHookStdinJson({ timeoutMs: 500 });
  if (piped && typeof piped === 'object' && Array.isArray(piped.steps)) {
    return piped;
  }
  if (piped && typeof piped === 'object') {
    return piped;
  }
  const action = rest[0];
  if (!action || !action.includes('.')) {
    usage();
    process.exit(2);
  }
  let params = {};
  const paramsIdx = paramsTokenIndex(rest);
  if (paramsFile) {
    params = JSON.parse(await readFile(paramsFile, 'utf8'));
  } else if (paramsIdx >= 0) {
    params = await parseParamsArg(rest, paramsIdx);
  }
  params = {
    ...parseKeyValueRestParams(rest.slice(1), { paramsIdx }),
    ...params,
  };
  if (projectId && Number.isFinite(projectId)) {
    params = normalizeStepParams(projectId, params, action);
  }
  const options = { stopOnError: true };
  if (executionIntent) {
    options.execution_intent = executionIntent;
  } else if (
    typeof action === 'string' &&
    (action.startsWith('agents.plan_') ||
      action.startsWith('diagnostics.reports.reconcile_'))
  ) {
    options.execution_intent = 'direct';
  }
  if (focusNodeId) {
    options.focus_node_id = focusNodeId;
    if (!params.focus_node_id && !params.node_id) {
      params.focus_node_id = focusNodeId;
    }
  }
  if (planExecuteMode) {
    options.plan_execute_mode = true;
  }
  const batch = {
    steps: [{ id: 's1', action, params }],
    options,
  };
  if (projectId && Number.isFinite(projectId)) {
    batch.context = { project_id: projectId };
  }
  return batch;
}

async function main() {
  const {
    projectId,
    file,
    executionIntent,
    focusNodeId,
    planExecuteMode,
    paramsFile,
    compact,
    batchAsync,
    idempotencyKey,
    instructionHash,
    rest,
    help,
  } = parseArgs(process.argv.slice(2));
  let cfg;
  try {
    cfg = JSON.parse(await readFile(MCP_PATH, 'utf8'));
  } catch {
    console.error(
      'No ~/.cursor/mcp.json — run /agentstack-authorize or click Connect on plugin AgentStack MCP.',
    );
    try {
      const { printAgentAuthPlaybook } = await import('./lib/mcpAuthAgentPlaybook.mjs');
      await printAgentAuthPlaybook({ scenario: 'unsigned' });
      console.error(
        'Agent: node provided_plugins/cursor-plugin/scripts/mcp-auth-start.mjs --device-code',
      );
    } catch {
      /* playbook optional */
    }
    process.exit(1);
  }
  if (help) printAuthHelpAndExit(cfg);
  const gate = describeAgentstackAuthGate(cfg);
  if (gate.kind !== 'ok') {
    console.error(
      formatAgentstackStatusCard({
        gateKind: gate.kind,
        additionalContext: gate.additionalContext,
        auth: describeAgentstackMcpAuth(cfg),
      }),
    );
    try {
      const { printAgentAuthPlaybook } = await import('./lib/mcpAuthAgentPlaybook.mjs');
      await printAgentAuthPlaybook({ scenario: gate.kind === 'expired_pat' ? 'expired' : 'unsigned' });
      console.error(
        'Agent: node provided_plugins/cursor-plugin/scripts/mcp-auth-start.mjs --device-code',
      );
    } catch {
      /* playbook optional */
    }
    process.exit(1);
  }
  const authHeaders = agentstackAuthHeaders(cfg);
  if (!authHeaders) {
    console.error(
      'No Bearer in mcpServers.agentstack — /agentstack-authorize or plugin MCP Connect (G-A174).',
    );
    try {
      const { printAgentAuthPlaybook } = await import('./lib/mcpAuthAgentPlaybook.mjs');
      await printAgentAuthPlaybook({ scenario: 'unsigned' });
    } catch {
      /* playbook optional */
    }
    process.exit(1);
  }
  const batch = await loadBatch({
    projectId,
    file,
    rest,
    executionIntent,
    focusNodeId,
    planExecuteMode,
    paramsFile,
  });
  applyBatchTransportOptions(batch, { batchAsync, idempotencyKey, instructionHash });
  if (projectId && Number.isFinite(projectId) && batch && !batch.context) {
    batch.context = { project_id: projectId };
  }
  const ctxPid = Number(batch?.context?.project_id || projectId || 0);
  const forceScope = process.argv.includes('--force-scope');
  const autoSplit = !process.argv.includes('--no-auto-split');
  const HUB_ACTIONS = loadEcosystemHubActions();
  const DIAG_ACTIONS = loadPlatformDiagnosticsActions();
  const CROSS_PROJECT_READ = loadCrossProjectReadActions();
  const ECOSYSTEM_PID = 1;

  const splitHostingPuts = process.argv.includes('--split-hosting-puts');

  if (ctxPid > 0 && Array.isArray(batch?.steps)) {
    warnIfSerialDiscoveryList(batch.steps);
    const listSteps = batch.steps.filter(
      (s) => s && typeof s === 'object' && String(s.action || '') === 'discovery.list',
    );
    const discoveryFanoutOk =
      process.argv.includes('--audit-discovery-list-fanout') ||
      String(process.env.AUDIT_DISCOVERY_LIST_FANOUT || '').trim() === '1';
    if (listSteps.length > 5 && !discoveryFanoutOk) {
      console.error(
        `discovery.list fanout: ${listSteps.length} steps in one batch — prefer discovery.summary once or --audit-discovery-list-fanout for matrix fan-out.`,
      );
      process.exit(2);
    }
    if (ctxPid === ECOSYSTEM_PID && !forceScope) {
      const kcfg = batch.steps.filter(
        (s) => s && typeof s === 'object' && String(s.action || '') === 'knowledge.config.get',
      );
      if (kcfg.length > 1) {
        console.error(
          'workflow_scope_leak: duplicate knowledge.config.get in context.project_id=1 batch — use expanded_systems_operator_read_batch SoT (one step, omit per-step project_id)',
        );
        process.exit(2);
      }
      const tenantPids = new Set();
      for (const step of batch.steps) {
        if (!step || typeof step !== 'object') continue;
        const sp = Number(step.params?.project_id || 0);
        if (sp > 1) tenantPids.add(sp);
      }
      if (tenantPids.size > 1) {
        console.error(
          `workflow_scope_leak: multiple tenant params.project_id in pid=1 batch (${[...tenantPids].join(',')}) — split or use auto-split`,
        );
        process.exit(2);
      }
    }
    let scopeLeak = false;
    for (const step of batch.steps) {
      if (!step || typeof step !== 'object') continue;
      const action = String(step.action || '');
      const homePid = Number(
        step.params?.home_project_id || step.params?.homeProjectId || 0,
      );
      const sp = Number(step.params?.project_id || homePid || 0);
      if (sp > 0 && sp !== ctxPid) {
        scopeLeak = true;
        const allowedHub =
          HUB_ACTIONS.has(action) && sp === ECOSYSTEM_PID && ctxPid > 1;
        const allowedDiag = DIAG_ACTIONS.has(action);
        const allowedCrossRead = CROSS_PROJECT_READ.has(action);
        if (allowedDiag || allowedHub || allowedCrossRead) {
          scopeLeak = false;
          continue;
        }
        if (!allowedHub) {
          const msg = `workflow_scope_leak: step.params.project_id=${sp} != context project_id=${ctxPid}`;
          if (forceScope) {
            console.warn(msg);
          } else if (autoSplit) {
            const parts = splitHubTenantBatch(batch, ctxPid, HUB_ACTIONS, ECOSYSTEM_PID);
            if (parts) {
              console.error(`${msg} — auto-split into ${parts.length} executes (use --no-auto-split to block)`);
              const merged = { data: { steps: [] } };
              for (const part of parts) {
                const partOut = await postOperatorBatch(part);
                const steps = partOut?.data?.steps ?? partOut?.steps ?? [];
                if (Array.isArray(steps)) merged.data.steps.push(...steps);
              }
              for (const step of merged.data.steps) {
                const sug = step?.data?.report_suggested ?? step?.report_suggested;
                if (sug?.next_action?.action === 'diagnostics.report') {
                  console.error(
                    'Hint: MCP returned report_suggested — run diagnostics.report with the prefill payload.',
                  );
                  break;
                }
              }
              const mergedView = compact ? compactExecuteSummary(merged, { full: false }) : merged;
              console.log(JSON.stringify(mergedView, null, 2));
              return;
            }
            console.error(msg);
            process.exit(2);
          } else {
            console.error(msg);
            process.exit(2);
          }
        }
      }
    }
    if (scopeLeak && forceScope) {
      // hub+tenant tolerated with --force-scope
    }
  }
  const hostingGrepParts = splitHostingGrepSteps(batch);
  if (hostingGrepParts) {
    console.error(
      `[mcp-execute] split-hosting-grep: ${hostingGrepParts.length} sequential executes (${batch.steps?.length || 0} steps, cap=${HOSTING_GREP_CAP})`,
    );
    const merged = { data: { steps: [] } };
    for (const part of hostingGrepParts) {
      const partOut = await postOperatorBatch(part);
      const steps = partOut?.data?.steps ?? partOut?.steps ?? [];
      if (Array.isArray(steps)) merged.data.steps.push(...steps);
      const failed = steps?.some((s) => s && s.ok === false);
      if (failed && part.options?.stopOnError !== false) break;
    }
    const mergedView = compact ? compactExecuteSummary(merged, { full: false }) : merged;
    console.log(JSON.stringify(mergedView, null, 2));
    return;
  }

  const hostingPatchParts = splitHostingPatchSteps(batch);
  if (hostingPatchParts) {
    console.error(
      `[mcp-execute] split-hosting-patch: ${hostingPatchParts.length} sequential executes (${batch.steps?.length || 0} steps, cap=${HOSTING_PATCH_CAP})`,
    );
    const merged = { data: { steps: [] } };
    for (const part of hostingPatchParts) {
      const partOut = await postOperatorBatch(part);
      const steps = partOut?.data?.steps ?? partOut?.steps ?? [];
      if (Array.isArray(steps)) merged.data.steps.push(...steps);
      const failed = steps?.some((s) => s && s.ok === false);
      if (failed && part.options?.stopOnError !== false) break;
    }
    const mergedView = compact ? compactExecuteSummary(merged, { full: false }) : merged;
    console.log(JSON.stringify(mergedView, null, 2));
    return;
  }

  const hostingParts = splitHostingPutSteps(batch, {
    cap: HOSTING_PUT_CAP,
    onePerExecute: splitHostingPuts,
  });
  if (hostingParts) {
    console.error(
      `[mcp-execute] split-hosting-puts: ${hostingParts.length} sequential executes (${batch.steps?.length || 0} steps)`,
    );
    const merged = { data: { steps: [] } };
    for (const part of hostingParts) {
      const partOut = await postOperatorBatch(part);
      const steps = partOut?.data?.steps ?? partOut?.steps ?? [];
      if (Array.isArray(steps)) merged.data.steps.push(...steps);
      const failed = steps?.some((s) => s && s.ok === false);
      if (failed && part.options?.stopOnError !== false) break;
    }
    const mergedView = compact ? compactExecuteSummary(merged, { full: false }) : merged;
    console.log(JSON.stringify(mergedView, null, 2));
    return;
  }

  const baseUrl = resolveMcpBaseUrl(cfg);
  const httpTimeoutMs = batchTimeoutMs(batch);
  const probeAction = String(batch?.steps?.[0]?.action || '').trim();
  if (process.env.AGENTSTACK_MCP_OP_VERBOSE !== '0') {
    console.error(
      `[mcp-execute] POST ${baseUrl.replace(/\/$/, '')}/mcp action=${probeAction || '(batch)'} timeoutMs=${httpTimeoutMs}`,
    );
  }
  let out;
  try {
    out = await executeBatch(batch, { timeoutMs: httpTimeoutMs });
  } catch (enqueueErr) {
    const msg = String(enqueueErr?.message || enqueueErr);
    const {
      isDurableIdempotencyConflictMessage,
      tryDurableReplayViaJobStatus,
    } = await import('./lib/mcpDurableReplayFallback.mjs');
    if (
      isDurableIdempotencyConflictMessage(msg) &&
      batch?.options?.async &&
      batch?.options?.idempotency_key
    ) {
      const replay = await tryDurableReplayViaJobStatus(batch, executeBatch, {
        timeoutMs: httpTimeoutMs,
      });
      if (replay) {
        console.error(
          '[mcp-execute] async idempotency conflict — returned discovery.job_status receipt',
        );
        out = replay;
      } else {
        throw enqueueErr;
      }
    } else {
      throw enqueueErr;
    }
  }
  out = normalizeSingleExecuteEnvelope(out);
  {
    const { resolveDurableReplayAfterConflict } = await import(
      './lib/mcpDurableReplayFallback.mjs'
    );
    const replay = await resolveDurableReplayAfterConflict(batch, out, executeBatch, {
      timeoutMs: httpTimeoutMs,
    });
    if (replay) {
      console.error(
        '[mcp-execute] async idempotency conflict (envelope) — returned discovery.job_status receipt',
      );
      out = normalizeSingleExecuteEnvelope(replay);
    }
  }
  const steps = out?.data?.steps ?? out?.steps;
  if (Array.isArray(steps)) {
    for (const step of steps) {
      const sug = step?.data?.report_suggested ?? step?.report_suggested;
      if (sug?.next_action?.action === 'diagnostics.report') {
        console.error(
          'Hint: MCP returned report_suggested — run diagnostics.report with the prefill payload.',
        );
        break;
      }
    }
  }
  const printed = compact ? compactExecuteSummary(out, { full: false }) : out;
  console.log(JSON.stringify(printed, null, 2));
}

export { STRING_CLI_PARAM_KEYS, coerceCliParamValue, parseKeyValueRestParams };

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

function exitProcessError(code) {
  setTimeout(() => process.exit(code), 50).unref?.();
}

if (invokedDirectly) {
  main()
    .catch((e) => {
      const msg = String(e?.message || e);
      if (/not_authenticated|unauthorized/i.test(msg)) {
        console.error(
          `${msg}\nHint: plugin-agentstack-* needs Connect; hooks use this CLI with Device Code Bearer.`,
        );
      } else if (
        /discovery_search_recursion|handle_required|batch_semantic_anchor_required|source_agent_unbound|action_required|batch_semantic_anchor_conflict/i.test(
          msg,
        )
      ) {
        console.error(
          `${msg}\nPlaybook: docs/operations/MCP_CLIENT_MISUSE_PLAYBOOK.md`,
        );
      } else {
        console.error(msg);
      }
      exitProcessError(1);
    });
}
