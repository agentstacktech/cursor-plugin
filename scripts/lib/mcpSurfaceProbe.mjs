/**
 * MCP surface contract probes (0.4.16+).
 * SoT: provided_plugins/scripts/lib/mcpSurfaceProbe.mjs — keep in sync via sync-plugin-kernel.mjs.
 */

export const MCP_EXECUTE_TOOL_CANONICAL = 'agentstack.execute';
export const MCP_EXECUTE_TOOL_ALIAS = 'agentstack_execute';
export const MCP_READ_TOOL_CANONICAL = 'agentstack.read';
export const MCP_DISCOVER_TOOL_CANONICAL = 'agentstack.discover';

/** Minimal tools/list row for unit tests (outputSchema + inputSchema wire). */
export function minimalExecuteToolFixture() {
  return {
    name: MCP_EXECUTE_TOOL_CANONICAL,
    outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    inputSchema: {
      type: 'object',
      properties: {
        steps: { type: 'array' },
        context: { type: 'object', properties: { project_id: { type: 'integer' } } },
        options: {
          type: 'object',
          properties: {
            async: {},
            idempotency_key: {},
            goal: {},
            focus_node_id: {},
            plan_execute_mode: {},
            execution_intent: {},
            stopOnError: {},
            continueOnError: {},
            recipe_id: {},
          },
        },
      },
    },
  };
}

/**
 * @param {string} baseUrl
 * @param {Record<string, string>|null} [authHeaders]
 * @returns {Promise<object[]>}
 */
export async function postToolsList(baseUrl, authHeaders = null) {
  const root = String(baseUrl || 'https://agentstack.tech').replace(/\/$/, '');
  const headers = { 'Content-Type': 'application/json', ...(authHeaders || {}) };
  const res = await fetch(`${root}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', params: {}, id: 1 }),
  });
  if (!res.ok) throw new Error(`tools/list HTTP ${res.status}`);
  const body = await res.json();
  const tools = body?.result?.tools;
  if (!Array.isArray(tools)) throw new Error('tools/list: missing result.tools array');
  return tools;
}

/**
 * @param {object[]} tools
 * @returns {{ ok: boolean, reason?: string }}
 */
export function evaluateMcpToolSurface(tools) {
  if (!Array.isArray(tools)) return { ok: false, reason: 'invalid tools array' };
  const names = tools.map((tool) => tool?.name);
  const counts = new Map();
  for (const name of names) counts.set(name, (counts.get(name) || 0) + 1);
  const required = [MCP_EXECUTE_TOOL_CANONICAL, MCP_READ_TOOL_CANONICAL];
  const allowed = new Set([...required, MCP_DISCOVER_TOOL_CANONICAL]);
  const duplicates = [...counts.entries()].filter(([, count]) => count !== 1).map(([name]) => name);
  const missing = required.filter((name) => !counts.has(name));
  const unexpected = names.filter((name) => !allowed.has(name));
  if (missing.length || duplicates.length || unexpected.length) {
    return {
      ok: false,
      reason: [
        missing.length ? `missing ${missing.join(', ')}` : '',
        duplicates.length ? `duplicate ${duplicates.join(', ')}` : '',
        unexpected.length
          ? `unexpected ${unexpected.map((name) => name || '<unnamed>').join(', ')}`
          : '',
      ].filter(Boolean).join('; '),
    };
  }
  if (tools.length < 2 || tools.length > 3) {
    return { ok: false, reason: `expected execute + read (optional discover), got ${tools.length} tools` };
  }
  const executeTool = tools.find((tool) => tool?.name === MCP_EXECUTE_TOOL_CANONICAL);
  if (!executeTool) {
    return { ok: false, reason: `missing ${MCP_EXECUTE_TOOL_CANONICAL}` };
  }
  const schema = executeTool.outputSchema;
  const union = schema && (schema.oneOf || schema.anyOf || schema.$defs);
  if (!schema || schema.type !== 'object' || union) {
    return {
      ok: false,
      reason:
        'agentstack.execute outputSchema root must be type:object with properties (Cursor drops tools/call on oneOf+$defs)',
    };
  }
  const inputCheck = evaluateExecuteInputSchema(executeTool);
  if (!inputCheck.ok) return inputCheck;
  const readTool = tools.find((tool) => tool?.name === MCP_READ_TOOL_CANONICAL);
  if (readTool?.annotations?.readOnlyHint !== true) {
    return { ok: false, reason: 'agentstack.read must declare annotations.readOnlyHint=true' };
  }
  const readInput = readTool.inputSchema;
  if (
    !readInput ||
    readInput.type !== 'object' ||
    !readInput.properties?.steps
  ) {
    return { ok: false, reason: 'agentstack.read inputSchema missing object steps' };
  }
  const discoverTool = tools.find((tool) => tool?.name === MCP_DISCOVER_TOOL_CANONICAL);
  if (
    discoverTool &&
    (discoverTool.annotations?.readOnlyHint !== true ||
      discoverTool.inputSchema?.type !== 'object')
  ) {
    return { ok: false, reason: 'agentstack.discover must be a read-only object tool' };
  }
  return { ok: true };
}

/** @param {object[]} tools */
export function evaluateExecuteInputSchema(tools) {
  const executeTool = Array.isArray(tools)
    ? tools.find((tool) => tool?.name === MCP_EXECUTE_TOOL_CANONICAL)
    : tools;
  const schema = executeTool?.inputSchema;
  if (!schema || typeof schema !== 'object') {
    return { ok: false, reason: 'agentstack.execute missing inputSchema' };
  }
  const props = schema.properties;
  if (!props?.steps || !props?.context?.properties?.project_id) {
    return { ok: false, reason: 'inputSchema wire missing steps or context.project_id' };
  }
  const optProps = props?.options?.properties;
  if (!optProps || typeof optProps !== 'object') {
    return { ok: false, reason: 'inputSchema missing options.properties' };
  }
  for (const key of [
    'async',
    'idempotency_key',
    'goal',
    'focus_node_id',
    'plan_execute_mode',
    'execution_intent',
    'stopOnError',
    'continueOnError',
    'recipe_id',
  ]) {
    if (!(key in optProps)) {
      return { ok: false, reason: `inputSchema.options missing ${key}` };
    }
  }
  return { ok: true };
}

/**
 * Postel: tools/call must accept underscore alias.
 * @param {string} baseUrl
 * @param {Record<string, string>} authHeaders
 */
/**
 * Session truth probe — tools/list and discovery.list alone can false-green.
 * @param {string} baseUrl
 * @param {Record<string, string>} authHeaders
 */
export async function postToolsCallAuthGetProfile(baseUrl, authHeaders) {
  const root = String(baseUrl || 'https://agentstack.tech').replace(/\/$/, '');
  const res = await fetch(`${root}/mcp`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: MCP_EXECUTE_TOOL_CANONICAL,
        arguments: {
          steps: [{ id: 'auth1', action: 'auth.get_profile', params: {} }],
          options: { stopOnError: true },
        },
      },
      id: 3,
    }),
  });
  if (!res.ok) throw new Error(`tools/call auth.get_profile HTTP ${res.status}`);
  const body = await res.json();
  if (body?.result?.isError !== false) {
    throw new Error(`auth.get_profile: ${toolsCallErrorDetail(body)}`);
  }
  return body;
}

export async function postToolsCallExecuteAlias(baseUrl, authHeaders) {
  const root = String(baseUrl || 'https://agentstack.tech').replace(/\/$/, '');
  const res = await fetch(`${root}/mcp`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: MCP_EXECUTE_TOOL_ALIAS,
        arguments: {
          steps: [{ id: 'p1', action: 'discovery.list', params: {} }],
          options: { stopOnError: true },
        },
      },
      id: 2,
    }),
  });
  if (!res.ok) throw new Error(`tools/call HTTP ${res.status}`);
  const body = await res.json();
  if (body?.result?.isError !== false) {
    throw new Error(`tools/call ${MCP_EXECUTE_TOOL_ALIAS}: ${toolsCallErrorDetail(body)}`);
  }
  return body;
}

/**
 * Short, secret-free reason from JSON-RPC tools/call isError payload.
 * @param {object} body
 * @returns {string}
 */
export function toolsCallErrorDetail(body) {
  const text = body?.result?.content?.[0]?.text;
  if (typeof text === 'string' && text.trim()) {
    const raw = text.trim();
    try {
      const parsed = JSON.parse(raw);
      const code = parsed.error_code || parsed.code;
      const err = parsed.error || parsed.message;
      if (err) {
        return [code, err].filter(Boolean).join(': ').replace(/\s+/g, ' ').trim().slice(0, 280);
      }
    } catch {
      /* plain text */
    }
    return raw.replace(/\s+/g, ' ').trim().slice(0, 280);
  }
  if (body?.error?.message) return String(body.error.message);
  return `isError=${body?.result?.isError}`;
}

/**
 * @param {string} baseUrl
 * @returns {Promise<{ mcp_surface_tools?: number, tools_count?: number }|null>}
 */
/**
 * POST context from plugin cache mcp.json only (not user ~/.cursor/mcp.json).
 * @param {object|null} cacheMcpJson
 */
export function pluginCacheMcpPostContext(cacheMcpJson) {
  const entry = cacheMcpJson?.mcpServers?.agentstack;
  const url = String(entry?.url || 'https://agentstack.tech/mcp').replace(/\/$/, '');
  const m = url.match(/^(https?:\/\/[^/]+)/i);
  const baseUrl = m ? m[1] : 'https://agentstack.tech';
  const headers = { 'Content-Type': 'application/json' };
  const raw = entry?.headers;
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string' && v.trim() && !String(v).includes('${')) {
        headers[k] = v.trim();
      }
    }
  }
  const auth = headers.Authorization || headers.authorization || '';
  const signed =
    typeof auth === 'string' && auth.startsWith('Bearer ') && auth.length > 'Bearer '.length;
  return { baseUrl, headers, signed };
}

/**
 * @param {{ signed: boolean, toolCount: number, surface: { ok: boolean, reason?: string } }}
 */
export function interpretPluginCacheProbe({ signed, toolCount, surface }) {
  if (!surface.ok) {
    return {
      cursorLikelyZeroTools: true,
      cursorReason: surface.reason || 'surface contract failed',
    };
  }
  if (toolCount === 0) {
    const unsigned =
      'cache mcp.json OAuth-only (no Bearer) — plugin-agentstack-* needs Connect (G-A174) or PAT mirror';
    return {
      cursorLikelyZeroTools: true,
      cursorReason: signed ? 'tools/list returned 0 tools with cache Bearer' : unsigned,
    };
  }
  if (!signed) {
    return {
      cursorLikelyZeroTools: false,
      cursorReason:
        'cache mcp.json OAuth-only (no Bearer) — Connect for Cursor UI; HTTP tools/list probe shows tools',
    };
  }
  return { cursorLikelyZeroTools: false, cursorReason: null };
}

/**
 * tools/list using plugin cache mcp.json headers only.
 * @param {object} cacheMcpJson
 * @param {{ fallbackBaseUrl?: string }} [opts]
 */
export async function probePluginCacheToolsList(cacheMcpJson, opts = {}) {
  const ctx = pluginCacheMcpPostContext(cacheMcpJson);
  const baseUrl = ctx.baseUrl || opts.fallbackBaseUrl || 'https://agentstack.tech';
  try {
    const tools = await postToolsList(baseUrl, ctx.headers);
    const surface = evaluateMcpToolSurface(tools);
    const { cursorLikelyZeroTools, cursorReason } = interpretPluginCacheProbe({
      signed: ctx.signed,
      toolCount: tools.length,
      surface,
    });
    return {
      signed: ctx.signed,
      baseUrl,
      toolCount: tools.length,
      tools,
      surface,
      cursorLikelyZeroTools,
      cursorReason,
    };
  } catch (e) {
    const msg = e?.message || String(e);
    return {
      signed: ctx.signed,
      baseUrl,
      toolCount: 0,
      tools: [],
      surface: { ok: false, reason: msg },
      cursorLikelyZeroTools: true,
      cursorReason: msg,
      error: msg,
    };
  }
}

export async function fetchMcpHealth(baseUrl) {
  const root = String(baseUrl || 'https://agentstack.tech').replace(/\/$/, '');
  const res = await fetch(`${root}/mcp/health`);
  if (!res.ok) return null;
  return res.json();
}
