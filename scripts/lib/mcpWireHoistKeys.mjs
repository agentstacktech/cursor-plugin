/** Parity with shared/mcp/wire_hoist_keys.py MCP_DIAGNOSTICS_BACKLOG_HOIST_KEYS */

export const MCP_DIAGNOSTICS_BACKLOG_HOIST_KEYS = [
  'orphan_count',
  'orphan_ingestable_count',
  'manifest_orphan_count',
  'orphan_ingestable_manifest_count',
  'orphan_count_source',
  'open_count',
  'open_count_audited',
  'linked_count',
  'link_rate',
  'graph_revision',
  'projection_stale',
  'tenant_open_count',
  'census_sot',
  'ecosystem_open_headline',
  'open_count_manifest_global',
];

/**
 * @param {object | null | undefined} sources — step, result, execute envelope (first wins per key)
 */
export function pickHoistedBacklogFields(...sources) {
  const out = {};
  for (const key of MCP_DIAGNOSTICS_BACKLOG_HOIST_KEYS) {
    for (const src of sources) {
      if (src && typeof src === 'object' && src[key] !== undefined) {
        out[key] = src[key];
        break;
      }
    }
  }
  return out;
}