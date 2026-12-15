/** Hosting git journal presets — gene agentstack-hosting skill */

import { operatorBatchOptions } from './mcpOpPresets.mjs';

export function hostingStatusBatch(pid, params) {
  return {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op hosting-status'),
    steps: [
      {
        id: 'status',
        action: 'hosting.git.status',
        params: { project_id: pid, ...params },
      },
    ],
  };
}

export function hostingJournalSteps(pid, params, { promote = false } = {}) {
  const steps = [
    {
      id: 'status',
      action: 'hosting.git.status',
      params: { project_id: pid, ...params },
    },
  ];
  if (promote && params.bucket_id) {
    steps.push({
      id: 'promote',
      action: 'hosting.git.promote_branch',
      params: {
        project_id: pid,
        bucket_id: params.bucket_id,
        target: params.target || 'prod',
      },
    });
  }
  if (params.bucket_id || params.job_id) {
    steps.push({
      id: 'journal',
      action: 'hosting.journal.job_status',
      params: {
        project_id: pid,
        bucket_id: params.bucket_id,
        job_id: params.job_id,
      },
    });
  }
  return steps;
}

export function hostingJournalBatch(pid, params, opts) {
  return {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op hosting-journal'),
    steps: hostingJournalSteps(pid, params, opts),
  };
}