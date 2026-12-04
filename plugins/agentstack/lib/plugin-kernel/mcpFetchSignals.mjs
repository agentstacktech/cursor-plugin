/**
 * AbortSignal helpers — fetch must always have a wall-clock bound (incl. body read).
 */

/**
 * @param {number} ms
 * @returns {AbortSignal}
 */
export function abortSignalTimeout(ms) {
  const n = Math.max(1, Number(ms) || 15_000);
  if (typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(n);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), n);
  if (typeof timer.unref === 'function') timer.unref();
  return ctrl.signal;
}

/**
 * @param {number} ms
 * @param {AbortSignal} [parent]
 */
export function mergeAbortSignals(ms, parent) {
  const local = abortSignalTimeout(ms);
  if (!parent) return local;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([local, parent]);
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (local.aborted || parent.aborted) onAbort();
  else {
    local.addEventListener('abort', onAbort, { once: true });
    parent.addEventListener('abort', onAbort, { once: true });
  }
  return ctrl.signal;
}

/**
 * @param {Response} res
 * @param {AbortSignal} signal
 */
export async function readJsonBody(res, signal) {
  const textPromise = res.text();
  let text;
  if (signal) {
    text = await Promise.race([
      textPromise,
      new Promise((_, reject) => {
        if (signal.aborted) reject(new Error('aborted'));
        signal.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      }),
    ]);
  } else {
    text = await textPromise;
  }
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}