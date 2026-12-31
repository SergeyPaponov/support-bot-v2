import { env } from './sources.js';
import { settings } from '../src/acquisition/config.js';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { readConfig } from '../src/config.js';
import { createApp } from '../src/api/app.js';
import { context, createLogger } from '../src/observability/log.js';

const key = randomUUID();
const config = readConfig({ SERVER_API_KEY: key, NODE_ENV: 'test' });

async function fixture(t: TestContext, capture = false) {
  const lines: string[] = [];
  const log = createLogger(config, line => lines.push(line));
  const { app, setReady } = createApp({ ...config, LOG_BODY_MODE: capture ? 'validated' : 'none' }, log, settings(env), async source => {
    if (source === 'splunk') return JSON.stringify({result:{status:400}});
    throw new Error('Synthetic optional source unavailable');
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const headers = { authorization: 'Bearer ' + key };
  const post = (body: string, type = 'application/json', auth = true) =>
    fetch(base + '/api/analyze', {
      method: 'POST', headers: { ...(auth ? headers : {}), 'content-type': type }, body
    });
  return { lines, post, setReady, get: (path: string, auth = false) =>
    fetch(base + path, { headers: auth ? headers : {} }) };
}

test('configuration rejects missing keys, unsafe TLS, invalid ports and production console', () => {
  assert.throws(() => readConfig({}), /SERVER_API_KEY/);
  for (const overrides of [{ PORT: '65536' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { NODE_ENV: 'production', LOG_FORMAT: 'console' }, { LOG_BODY_MODE: 'raw' }])
    assert.throws(() => readConfig({ SERVER_API_KEY: key, ...overrides }), /Invalid configuration/);
  assert.throws(() => readConfig({SERVER_API_KEY: key + ' '}), e => !String(e).includes(key));
});

test('public probes track readiness separately and metrics require auth', async t => {
  const f = await fixture(t);
  assert.equal((await f.get('/healthz')).status, 200);
  assert.equal((await f.get('/readyz')).status, 503);
  f.setReady(true);
  assert.equal((await f.get('/readyz')).status, 200);
  f.setReady(false);
  assert.equal((await f.get('/readyz')).status, 503);
  assert.equal((await f.get('/metrics')).status, 401);
});

test('authenticate before parsing, reject malformed input without leaking request data', async t => {
  const f = await fixture(t, true);
  const marker = randomUUID();
  assert.equal((await f.post('{', 'application/json', false)).status, 401);
  assert.equal((await f.post('{}', 'text/plain')).status, 415);
  assert.equal((await f.post('x'.repeat(33000))).status, 413);
  for (const body of ['{' + marker, '{}', '[]', '{"transaction_id":1}',
    JSON.stringify({transaction_id: marker, apiId: 'extra'}),
    JSON.stringify({transaction_id: marker + '\ninvalid'}),
    JSON.stringify({transaction_id: 'x'.repeat(129)})]) {
    const response = await f.post(body);
    assert.equal(response.status, 400);
    const data = await response.json();
    assert.equal(data.request_id, response.headers.get('x-request-id'));
    assert.ok(data.error.message);
    assert.ok(!JSON.stringify(data).includes(marker));
  }
  assert.ok(!f.lines.join('').includes(marker));
  assert.ok(f.lines.some(l => l.includes('validation.error')));
});

test('concurrent requests keep distinct IDs, timings and bounded metric labels', async t => {
  const f = await fixture(t);
  const ids = ['tx-1', 'tx-2', 'tx-1', 'tx-3'];
  const requests = await Promise.all(ids.map(async transaction_id => {
    const res = await f.post(JSON.stringify({ transaction_id }));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.report_mode, 'local_fallback');
    assert.equal(data.request_id, res.headers.get('x-request-id'));
    return data.request_id;
  }));
  assert.equal(new Set(requests).size, ids.length);
  const metrics = await (await f.get('/metrics?token=' + key, true)).text();
  assert.match(metrics, /route="\/api\/analyze",status="200"} 4/);
  assert.doesNotMatch(metrics, /tx-|request_id|transaction_id/);
  assert.ok(!f.lines.join('').includes(key));
  const records = f.lines.map(l => JSON.parse(l));
  requests.forEach((id, i) => {
    const all = records.filter(r => r.request_id === id);
    assert.ok(all.some(r => r.event === 'acquisition.end'));
    assert.ok(all.slice(1).every(r => r.transaction_id === ids[i]));
    const logs = all.filter(r => ['http.request','validation.success','http.response'].includes(r.event));
    assert.deepEqual(logs.map(r => r.event), ['http.request', 'validation.success', 'http.response']);
    assert.equal(logs[1].body, undefined);
    assert.equal(logs[1].transaction_id, ids[i]);
    assert.equal(logs[2].transaction_id, ids[i]);
    assert.ok(logs[2].duration_ms >= 0);
  });
});

test('authorized capture logs only validated body', async t => {
  const f = await fixture(t, true);
  const body = {transaction_id: 'tx.synthetic:42'};
  await f.post(JSON.stringify(body));
  const record = f.lines.map(l => JSON.parse(l)).find(r => r.event === 'validation.success');
  assert.deepEqual(record.body, body);
});

test('async context survives interleaved work and expires outside its scope', async () => {
  await Promise.all([1,2,3].map(n => context.run({request_id: String(n), start: 0}, async () => {
    await delay(4-n);
    assert.equal(context.getStore()?.request_id, String(n));
  })));
  assert.equal(context.getStore(), undefined);
});

test('both formats retain HTTP diagnostics and nested causes without mutating data', () => {
  const hidden = randomUUID();
  const details = { status: 502, headers: { authorization: hidden, cookie: hidden },
    nested: [{client_secret: hidden}], url: 'https://user:' + hidden + '@example.invalid/path',
    error: new Error('Synthetic gateway failure\nBearer ' + hidden, {
      cause: new Error('Connection refused password=' + hidden)
    }) };
  const original = JSON.stringify(details);
  for (const LOG_FORMAT of ['json', 'console'] as const) {
    const lines: string[] = [];
    createLogger({...config, LOG_FORMAT}, l => lines.push(l))('http.error', 'Request failed', details, 'ERROR');
    const line = lines[0]!;
    assert.ok(!line.includes(hidden));
    assert.doesNotMatch(line, /[\r\n]/);
    assert.match(line, /502/);
    assert.match(line, /Connection refused/);
    assert.match(line, /Synthetic gateway failure/);
    if (LOG_FORMAT === 'json') assert.ok(JSON.parse(line).error.stack);
    else assert.match(line, /ERROR http.error/);
  }
  assert.equal(JSON.stringify(details), original);
});
