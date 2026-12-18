/**
 * Shared MCP catalog URL + delta merge (plugin kernel + tests).
 * Gene: repo.plugins.capability_routing.gen1
 */

/**
 * @param {string} baseUrl
 * @param {{ sinceEtag?: string|null, delta?: boolean, hot?: boolean }} [opts]
 */
export function catalogActionsUrl(baseUrl, { sinceEtag = null, delta = false, hot = false } = {}) {
  const url = new URL('/mcp/actions', baseUrl);
  url.searchParams.set('schemas', hot ? 'hot' : 'public');
  if (sinceEtag) url.searchParams.set('since_etag', sinceEtag);
  if (delta && sinceEtag) url.searchParams.set('delta', '1');
  return url.toString();
}

/**
 * @param {{ action: string }[]} existingActions
 * @param {{ domains?: Record<string, unknown[]>, removed_actions?: string[] }} deltaPayload
 */
export function mergeCatalogDelta(existingActions, deltaPayload) {
  const byAction = new Map();
  for (const row of existingActions || []) {
    if (row?.action) byAction.set(row.action, row);
  }
  const removed = new Set(deltaPayload?.removed_actions || []);
  for (const list of Object.values(deltaPayload?.domains || {})) {
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      if (!row?.action) continue;
      if (row.removed || removed.has(row.action)) {
        byAction.delete(row.action);
      } else {
        byAction.set(row.action, row);
      }
    }
  }
  for (const action of removed) byAction.delete(action);
  return Array.from(byAction.values());
}

/**
 * @param {unknown} payload
 * @returns {boolean}
 */
export function isCatalogDeltaPayload(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.delta_fallback) return false;
  if (payload.delta === true) return true;
  return Boolean(payload.domains && (payload.removed_actions || payload.since_etag));
}

/** Server returned full catalog because prior etag was unknown (`delta_fallback`). */
export function isCatalogDeltaFallbackFull(payload) {
  return Boolean(payload && typeof payload === 'object' && payload.delta_fallback);
}

/**
 * @param {{ action: string }[]} existingActions
 * @param {object} responseBody — delta partial, full fallback, or full catalog
 * @param {(body: unknown) => { action: string }[]} flattenFull
 */
export function resolveCatalogActionsAfterFetch(existingActions, responseBody, flattenFull) {
  if (isCatalogDeltaFallbackFull(responseBody)) {
    return flattenFull(responseBody);
  }
  if (responseBody?.delta === true || isCatalogDeltaPayload(responseBody)) {
    return mergeCatalogDelta(existingActions, responseBody);
  }
  const flat = flattenFull(responseBody);
  return flat.length ? flat : existingActions;
}
