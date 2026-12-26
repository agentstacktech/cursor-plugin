/**
 * Operator notify rails — Telegram DM vs AgentBus IDE inbox (no deploy/logs JSON batches).
 * Gene: repo.plugins.operator_mcp_cli.gen1
 */

export const FLAGSHIP_BOT_ID = '8e9bf03a-2874-42b1-abb6-edadd552813c';
export const LANCE_TELEGRAM_DM_CONVERSATION_ID =
  'bot_8e9bf03a-2874-42b1-abb6-edadd552813c_telegram_user_464675656';
export const OPERATOR_SPEAKER = 'cursor-deploy';

/** @typedef {'telegram' | 'lance' | 'cursor-ops' | 'cursor-deploy'} NotifyChannel */

const CHANNEL_ALIASES = {
  telegram: 'telegram',
  lance: 'telegram',
  tg: 'telegram',
  'cursor-ops': 'cursor-ops',
  ops: 'cursor-ops',
  'cursor-deploy': 'cursor-deploy',
  deploy: 'cursor-deploy',
};

/**
 * @param {string} raw
 * @returns {NotifyChannel}
 */
export function normalizeNotifyChannel(raw) {
  const key = String(raw || '').trim().toLowerCase();
  const ch = CHANNEL_ALIASES[key];
  if (!ch) {
    throw new Error(
      `unknown notify channel "${raw}" — use telegram|cursor-ops|cursor-deploy`,
    );
  }
  return ch;
}

/**
 * Build MCP step for one-shot operator report (send vs reply).
 * @param {NotifyChannel} channel
 * @param {number} projectId
 * @param {string} text
 * @param {Record<string, unknown>} extra
 */
export function buildNotifyStep(channel, projectId, text, extra = {}) {
  const pid = Number(projectId) || 1;
  if (channel === 'telegram') {
    const idem = String(extra.idempotency_key || extra.idempotencyKey || '').trim();
    const params = {
      bot_id: FLAGSHIP_BOT_ID,
      conversation_id: LANCE_TELEGRAM_DM_CONVERSATION_ID,
      text,
      source_agent_id: OPERATOR_SPEAKER,
      project_id: pid,
      operator_notify_compact: true,
    };
    if (idem.length >= 8) {
      params.idempotency_key = idem;
    }
    return { action: 'bots.bus.send', params, label: 'notify.telegram' };
  }
  const params = {
    reply_target: channel,
    source_agent_id: OPERATOR_SPEAKER,
    text,
    project_id: pid,
  };
  return { action: 'bots.bus.reply', params, label: `notify.${channel}` };
}