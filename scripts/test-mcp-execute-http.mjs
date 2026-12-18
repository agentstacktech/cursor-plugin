#!/usr/bin/env node
import assert from 'node:assert/strict';
import { postAgentstackExecute, postAgentstackRead } from '../plugins/agentstack/lib/plugin-kernel/mcpExecuteHttp.mjs';

const originalFetch = globalThis.fetch;
try {
  let writeCalls = 0;
  globalThis.fetch = async () => {
    writeCalls += 1;
    return { ok: false, status: 502, headers: { get: () => '0' } };
  };
  await assert.rejects(
    postAgentstackExecute('https://example.test', {}, { action: 'projects.create_project_anonymous' }),
    (error) => error.code === 'mcp_execute_outcome_unknown' && error.outcome_unknown === true,
  );
  assert.equal(writeCalls, 1, 'ambiguous execute responses must not replay a write');

  let admittedWriteCalls = 0;
  globalThis.fetch = async () => {
    admittedWriteCalls += 1;
    if (admittedWriteCalls === 1) {
      return { ok: false, status: 503, headers: { get: () => '0' } };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ result: { isError: false, structuredContent: { accepted: true } } }),
    };
  };
  assert.deepEqual(
    await postAgentstackExecute('https://example.test', {}, { action: 'projects.create_project_anonymous' }, { timeoutMs: 500 }),
    { accepted: true },
  );
  assert.equal(admittedWriteCalls, 2, 'pre-dispatch 503 admission may be retried');

  let readCalls = 0;
  globalThis.fetch = async (_url, options) => {
    readCalls += 1;
    assert.ok(options.signal, 'operator timeout must reach fetch as an AbortSignal');
    if (readCalls === 1) {
      return { ok: false, status: 502, headers: { get: () => '0' } };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ result: { isError: false, structuredContent: { ok: true } } }),
    };
  };
  assert.deepEqual(
    await postAgentstackRead('https://example.test', {}, { action: 'system.ping' }, { timeoutMs: 500 }),
    { ok: true },
  );
  assert.equal(readCalls, 2, 'read requests may retry gateway failures');

  let timeoutSignalSeen = false;
  globalThis.fetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    timeoutSignalSeen = Boolean(signal);
    signal.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  });
  await assert.rejects(
    postAgentstackExecute('https://example.test', {}, { action: 'projects.create_project_anonymous' }, { timeoutMs: 15 }),
    (error) => error.code === 'mcp_execute_outcome_unknown' && error.outcome_unknown === true,
  );
  assert.equal(timeoutSignalSeen, true, 'execute timeout must abort the in-flight HTTP request');

  let delayedAdmissionCalls = 0;
  globalThis.fetch = async () => {
    delayedAdmissionCalls += 1;
    return { ok: false, status: 503, headers: { get: () => '60' } };
  };
  await assert.rejects(
    postAgentstackExecute('https://example.test', {}, { action: 'projects.create_project_anonymous' }, { timeoutMs: 15 }),
    (error) => error.code === 'mcp_request_timeout' && error.outcome_unknown !== true,
  );
  assert.equal(delayedAdmissionCalls, 1, 'the overall deadline must abort retry backoff');
} finally {
  globalThis.fetch = originalFetch;
}

console.log('test-mcp-execute-http: ok');
