/**
 * Poll async jobs — hosting UUID → hosting.site.build_status first (pool-safe).
 * @see agentstack-unified-sdk/packages/core/src/mcp/pollMcpAsyncJob.ts
 */
import { executeBatch } from './mcpOperatorSession.mjs';
import { operatorBatchOptions } from './mcpOpPresets.mjs';
import { stepResultData } from './mcpCompactSummary.mjs';
import { responseSteps } from './mcpIntakePhased.mjs';

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'succeeded']);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function asRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value;
}

export function jobStatusFromEnvelope(envelope) {
  const root = asRecord(envelope) || {};
  const data = asRecord(root.data);
  // ``discovery.job_status`` stores the execute batch under ``data.steps``.
  // ``responseSteps`` treats that array as the MCP batch and would read the
  // inner action status (``ok`` / ``success``) instead of the job status.
  if (data && (typeof data.job_id === 'string' || typeof data.jobId === 'string')) {
    return data;
  }
  const steps = responseSteps(root);
  const step = steps[0];
  const extracted = step ? stepResultData(step) : data;
  return asRecord(extracted) || data || root;
}

function pollTimeoutMs() {
  return Math.min(
    25_000,
    Math.max(8_000, Number(process.env.AGENTSTACK_MCP_JOB_POLL_TIMEOUT_MS || 12_000)),
  );
}

function isHostingSiteBuildJobId(jobId) {
  const jid = String(jobId || '').trim();
  if (!jid || /^mcp-/i.test(jid)) return false;
  if (/^hsb_/i.test(jid)) return true;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(jid);
}

async function pollHostingBuildStatus(jobId, pid) {
  const hostRaw = await executeBatch(
    {
      context: { project_id: pid },
      options: operatorBatchOptions('mcp-op job-wait hosting'),
      steps: [
        {
          id: 'host',
          action: 'hosting.site.build_status',
          params: { job_id: jobId, project_id: pid },
        },
      ],
    },
    { timeoutMs: pollTimeoutMs() },
  );
  const hostData = jobStatusFromEnvelope(hostRaw);
  const job = asRecord(hostData.job) || asRecord(hostData.data?.job);
  if (job) {
    return { ...hostData, ...job, job_id: jobId, poll_plane: 'hosting.site.build_status' };
  }
  return hostData;
}

async function pollMcpJobStatus(jobId, pid) {
  const raw = await executeBatch(
    {
      context: { project_id: pid },
      options: operatorBatchOptions('mcp-op job-wait'),
      steps: [
        {
          id: 'job',
          action: 'discovery.job_status',
          params: { job_id: jobId, project_id: pid },
        },
      ],
    },
    { timeoutMs: pollTimeoutMs() },
  );
  return jobStatusFromEnvelope(raw);
}

/**
 * @param {string} jobId
 * @param {{ projectId?: number, intervalMs?: number, maxAttempts?: number, onProgress?: (row: object) => void }} [opts]
 */
export async function pollMcpJobUntilTerminal(jobId, opts = {}) {
  const pid = Number(opts.projectId || 1);
  const baseInterval = Math.max(1500, opts.intervalMs ?? 2500);
  const max = Math.max(1, opts.maxAttempts ?? 480);
  let delayMs = baseInterval;
  let last = { job_id: jobId, status: 'queued' };

  const hostingFirst = isHostingSiteBuildJobId(jobId);

  async function pollOnce() {
    if (hostingFirst) {
      const hostRow = await pollHostingBuildStatus(jobId, pid);
      if (hostRow && hostRow.status != null && String(hostRow.status).length > 0) {
        return hostRow;
      }
    }
    const data = await pollMcpJobStatus(jobId, pid);
    const errCode = String(data.error_code || data?.error?.code || '').toLowerCase();
    const missingJob =
      errCode === 'not_found' || String(data.message || '').toLowerCase().includes('not found');
    if (missingJob && isHostingSiteBuildJobId(jobId)) {
      return pollHostingBuildStatus(jobId, pid);
    }
    return data;
  }

  const maxDelay = Math.max(
    10_000,
    Number(process.env.AGENTSTACK_MCP_JOB_POLL_MAX_DELAY_MS || 30_000),
  );

  function isTransientPollFailure(errOrData) {
    const msg = String(
      errOrData?.message || errOrData?.error || errOrData || '',
    ).toLowerCase();
    const code = String(errOrData?.error_code || errOrData?.status || '').toLowerCase();
    return (
      code === '503' ||
      /\b503\b|\b502\b|\b504\b|server_busy|database_pool|tools\/call http 503/i.test(
        msg,
      )
    );
  }

  for (let i = 0; i < max; i += 1) {
    let data;
    try {
      data = await pollOnce();
    } catch (err) {
      if (isTransientPollFailure(err)) {
        last = { ...last, job_id: jobId, transient_poll_error: String(err?.message || err) };
        opts.onProgress?.(last);
        await sleep(delayMs);
        delayMs = Math.min(Math.round(delayMs * 1.25), maxDelay);
        continue;
      }
      throw err;
    }
    if (isTransientPollFailure(data)) {
      last = { ...data, job_id: jobId, transient_poll_error: data.message || data.error_code };
      opts.onProgress?.(last);
      await sleep(delayMs);
      delayMs = Math.min(Math.round(delayMs * 1.25), maxDelay);
      continue;
    }
    last = { ...data, job_id: jobId };
    opts.onProgress?.(last);
    const status = String(data.status ?? '').toLowerCase();
    if (TERMINAL.has(status)) {
      return {
        ...last,
        ok: status === 'completed' || status === 'succeeded',
        terminal: true,
      };
    }
    await sleep(delayMs);
    delayMs = Math.min(Math.round(delayMs * 1.25), maxDelay);
  }
  const resumeAction = last.poll_plane || 'discovery.job_status';
  return {
    ...last,
    ok: false,
    pending_timeout: true,
    error_code: 'async_job_poll_timeout',
    resume: {
      action: resumeAction,
      params: { job_id: jobId, project_id: pid },
    },
  };
}

export function extractAsyncJobId(envelope) {
  const data = jobStatusFromEnvelope(envelope);
  const direct = data.job_id || data.jobId;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const nested = asRecord(data.data);
  if (nested?.job_id) return String(nested.job_id);
  return null;
}