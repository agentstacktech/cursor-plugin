/**
 * Diagnostics report CLI — resolve / list without JSON batch files.
 */

import { readFile } from 'node:fs/promises';
import { paramsFromTail, peelArgvFlags } from './mcpOpParams.mjs';

const REPORT_IDS_FILE = [
  {
    names: ['--report-ids-file'],
    assign: (b, v) => { b.reportIdsFile = v; },
  },
];

function parseReportIdsParam(params) {
  const raw = params.report_ids ?? params.report_id_list;
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return null;
    if (text.includes(',')) {
      return text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return [text];
  }
  return null;
}

export function reportResolveParamsFromTail(projectId, tail) {
  const params = paramsFromTail(projectId, tail);
  const rid = String(params.report_id || '').trim();
  if (!rid) {
    throw Object.assign(new Error('report_id= required'), { code: 'EARGS' });
  }
  if (!params.summary && !params.note) {
    throw Object.assign(
      new Error('summary= required (resolution evidence for manifest)'),
      { code: 'EARGS' },
    );
  }
  return {
    project_id: Number(projectId),
    report_id: rid,
    status: String(params.status || 'resolved'),
    summary: String(params.summary ?? params.note ?? ''),
  };
}

export async function reportResolveManyStepsFromTail(projectId, tail) {
  const peeled = peelArgvFlags(tail, REPORT_IDS_FILE);
  const params = paramsFromTail(projectId, peeled.rest);
  let ids = parseReportIdsParam(params);
  if (peeled.reportIdsFile) {
    const text = await readFile(peeled.reportIdsFile, 'utf8');
    ids = text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (!ids?.length) {
    throw Object.assign(
      new Error('report_ids=r1,r2 or --report-ids-file path (one id per line)'),
      { code: 'EARGS' },
    );
  }
  const summary = String(params.summary ?? params.note ?? '').trim();
  if (!summary) {
    throw Object.assign(new Error('summary= required for all reports'), { code: 'EARGS' });
  }
  const status = String(params.status || 'resolved');
  const capped = ids.slice(0, 50);
  const pid = Number(projectId);
  if (capped.length === 1) {
    return [
      {
        id: 'report-resolve',
        action: 'diagnostics.report_update',
        params: {
          project_id: pid,
          report_id: capped[0],
          status,
          summary,
        },
      },
    ];
  }
  return [
    {
      id: 'report-resolve-many',
      action: 'diagnostics.report_update',
      params: {
        project_id: pid,
        report_ids: capped,
        status,
        summary,
      },
    },
  ];
}