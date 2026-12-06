/**
 * MCP OAuth reconnect transport SoT for operator CLI (mirrors SPA mcpOAuthReconnectRouter.ts).
 * Gene: core.auth.oauth_external.gen1 · B-05
 */

/** @param {string} authorizePath */
export function callbackWantsTopLevelRedirect(authorizePath) {
  try {
    const uri =
      new URL(authorizePath, 'https://agentstack.tech').searchParams.get('redirect_uri') || '';
    if (!uri.startsWith('https://') && !uri.startsWith('http://')) return false;
    const host = new URL(uri).hostname;
    return host !== 'localhost' && host !== '127.0.0.1';
  } catch {
    return false;
  }
}

/** @param {string} authorizePath */
export function resolveMcpOAuthResumeTransport(authorizePath) {
  return callbackWantsTopLevelRedirect(authorizePath)
    ? 'bridge_first_https'
    : 'native_json_resume';
}