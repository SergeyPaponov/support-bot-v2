import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

test('service listens on loopback, becomes ready and drains on SIGTERM', { timeout: 10000 }, async t => {
  const key = randomUUID();
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    env: { SERVER_API_KEY: key, NODE_ENV: 'test', PORT: '0', HOST: '127.0.0.1' }
  });
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL'); });
  const closed = once(child, 'close');
  const events: string[] = [];
  let port = 0;
  for await (const line of createInterface({input: child.stdout})) {
    assert.ok(!line.includes(key));
    const row = JSON.parse(line);
    events.push(row.event);
    if (row.event === 'service.listening') port = row.address.port;
    if (row.event === 'service.ready') {
      const res = await fetch('http://127.0.0.1:' + port + '/readyz');
      assert.deepEqual(await res.json(), {status: 'ready'});
      child.kill('SIGTERM');
    }
  }
  assert.equal((await closed)[0], 0);
  assert.deepEqual(events.filter(e => e.startsWith('service.')), [
    'service.start', 'service.listening', 'service.ready', 'service.unready', 'service.shutdown', 'service.stopped'
  ]);
});
