import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:https';
import { once } from 'node:events';
import { Failure, transport } from '../src/acquisition/transport.js';

test('loopback HTTPS verifies trust, supports isolated test TLS, bounds streams and refuses redirects', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'wp2-tls-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-keyout', 'key.pem', '-out', 'cert.pem'], {cwd:dir, stdio:'ignore'});
  const server = createServer({
    key: readFileSync(join(dir,'key.pem')), cert: readFileSync(join(dir,'cert.pem'))
  }, (req,res) => {
    if (req.url === '/redirect') res.writeHead(302, {location:'/ok'}).end();
    else if (req.url === '/long') res.end('one\ntwo\nthree');
    else if (req.url === '/wait') res.write('wait');
    else if (req.url === '/json') res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end('{"x":1}');
    else if (req.url === '/large') res.writeHead(200,{'Content-Type':'application/json'}).end('{"x":"é"}');
    else if (req.url === '/slow') res.writeHead(200,{'Content-Type':'application/json'}).write('{');
    else if (req.url === '/partial') res.writeHead(206,{'Content-Type':'application/json'}).end('{}');
    else res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  t.after(() => {server.closeAllConnections(); server.close();});
  await once(server,'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = (path:string) => new URL('https://127.0.0.1:'+addr.port+path);
  const options = {timeoutMs:1000,bytes:8,debugInsecure:false};
  const clients = {token:options,management:options,analytics:options,splunk:options};
  const log = () => {};
  await assert.rejects(transport(clients,log)('splunk',url('/ok'),{}), /SELF_SIGNED|CERT/);
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  });
  const vertex = transport({vertex:{...options,debugInsecure:true,timeoutMs:300}},log,true);
  const post = (path:string) => vertex('vertex',url(path),{},'{}');
  assert.equal(await post('/json'),'{"x":1}');
  await assert.rejects(post('/large'), /Response byte limit/);
  await assert.rejects(post('/ok'), /Invalid response metadata/);
  await assert.rejects(post('/partial'), /Invalid response metadata/);
  await assert.rejects(post('/slow'), /ABORT_ERR/);
  const send = transport({...clients,splunk:{...options,debugInsecure:true,timeoutMs:300}},log,true);
  assert.equal(await send('splunk',url('/ok'),{}),'ok');
  await assert.rejects(send('token',url('/ok'),{}),/SELF_SIGNED|CERT/);
  await assert.rejects(send('splunk',url('/redirect'),{}), (e) => e instanceof Failure && e.status === 302);
  await assert.rejects(send('splunk',url('/long'),{}), (e) => e instanceof Failure && e.partial === 'one\ntwo\n');
  await assert.rejects(send('splunk',url('/wait'),{}), /ABORT|RESET/);
});
