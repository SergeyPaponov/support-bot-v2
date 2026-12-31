import {test} from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { settings } from '../src/acquisition/config.js';
import { Failure, transport, type Send } from '../src/acquisition/transport.js';
import { createAcquisition } from '../src/acquisition/index.js';
import { apicClient } from '../src/acquisition/auth.js';
import { normalize } from '../src/acquisition/events.js';
import { createApp } from '../src/api/app.js';
import { readConfig } from '../src/config.js';
import { once } from 'node:events';

import { env } from './sources.js';
const c = settings(env);
const log = () => {};
const line = (result:unknown) => JSON.stringify({result})+'\n';
const row = {api_ref:'billing:1',status:400};
const grant = JSON.stringify({access_token: randomUUID()});
const list = JSON.stringify({total_results:1,results:[{id:'api1',name:'billing',version:'1'}]});
const spec = 'swagger: "2.0"\npaths: {}';
const empty = JSON.stringify({events:[],total:0});

test('14-day search, no count cap, skip Analytics and fetch the exact Swagger version', async () => {
  for (const mode of ['error-details','full-details']) {
    const calls:string[] = [];
    let form = new URLSearchParams();
    const result = await createAcquisition(settings({...env,DETAILS_MODE:mode}),log,async (source,url,headers,body)=>{
      calls.push(source);
      if (source==='splunk') {
        form = new URLSearchParams(body);
        return line(row).repeat(250);
      }
      if (source==='token') return grant;
      return url.pathname.endsWith('/api1/document') ? spec : list;
    })('tx');
    assert.deepEqual(calls,['splunk','token','management','management']);
    assert.equal(result.events.length,250);
    assert.equal(result.spec?.swagger,'2.0');
    assert.equal(form.get('earliest_time'),result.start);
    assert.equal(form.get('latest_time'),result.end);
    assert.equal(Date.parse(result.end)-Date.parse(result.start),14*86400000);
    assert.doesNotMatch(form.get('search')!,/\|\s*head/i);
    assert.equal(form.get('search')!.includes('_raw=if'),mode==='error-details');
  }
});

test('paged Analytics enriches missing identity, excludes unrelated records and shares grant',async()=>{
  let grants=0;
  const offsets:string[]=[];
  const result=await createAcquisition(c,log,async(source,url)=>{
    if(source==='splunk') return line({status:400});
    if(source==='token') { grants++; return grant; }
    if(source==='management') return url.pathname.endsWith('document') ? spec : list;
    offsets.push(url.searchParams.get('offset')!);
    const event={...row,datetime:url.searchParams.get('start'),global_transaction_id:'tx'};
    return JSON.stringify({total:3,events:offsets.length===1 ? [{id:'a',event}] :
      [{...event,global_transaction_id:'other',api_ref:'other:2'},{...event,id:'b'}]});
  })('tx');
  assert.equal(grants,1);
  assert.deepEqual(offsets,['0','1']);
  assert.equal(result.events.length,3);
  assert.equal(result.coverage.analytics,'incomplete');
  assert.equal(result.api.reason,'resolved');
  assert.ok(result.spec);
});

test('partial export, malformed JSON, Mainframe and optional source failure preserve evidence',async()=>{
  const data=line({...row,_raw:'{bad'})+line({_raw:'MAINFRAME 0000'})+'broken\n';
  const result=await createAcquisition(c,log,async source=>{
    if(source==='splunk') throw new Failure('size',200,data);
    if(source==='token') return grant;
    throw new Failure('timeout');
  })('tx');
  assert.equal(result.outcome,'found');
  assert.deepEqual(result.events.map(e=>e.format),['malformed-json','text']);
  assert.equal(result.events[1]?.original._raw,'MAINFRAME 0000');
  assert.deepEqual(result.coverage,{splunk:'incomplete',analytics:'unavailable',management:'unavailable'});
  assert.equal(normalize({_raw:'<s:Envelope><returnCode>503</returnCode></s:Envelope>'},'S1').status,'503');
});

test('count discrepancies and conflicting names retain records and prevent guessed Management requests',async()=>{
  const calls:string[]=[];
  const result=await createAcquisition(c,log,async source=>{
    calls.push(source);
    if(source==='splunk') return line({...row,expected_count:10})+line({...row,api_name:'other'});
    return source==='token'?grant:empty;
  })('tx');
  assert.equal(result.api.reason,'ambiguous');
  assert.equal(result.coverage.splunk,'incomplete');
  assert.equal(result.events.length,2);
  assert.ok(!calls.includes('management'));
});

test('single-flight grants, short TTL, fallback TTL and exactly one retry per 401',async()=>{
  let grants=0, requests=0, now=0;
  const url=new URL(c.APIC_PLATFORM_URL);
  const get=apicClient(c,async(source,u,headers,body)=>{
    if(source==='token'){
      assert.equal(u.pathname,'/api/token');
      assert.equal(JSON.parse(body!).grant_type,'password');
      return JSON.stringify({access_token:String(++grants),expires_in:grants===1?10:undefined});
    }
    requests++;
    if(now<0) throw new Failure('Unauthorized',401);
    return headers.authorization!;
  },log,()=>now);
  await Promise.all([get('analytics',url),get('management',url)]);
  assert.equal(grants,1);
  now=5000;
  assert.equal(await get('analytics',url),'Bearer 2');
  now+=28500000;
  assert.equal(await get('management',url),'Bearer 3');
  now=-1;
  await assert.rejects(get('analytics',url),/Unauthorized/);
  assert.equal(requests,6);
  assert.equal(grants,4);
});

test('unsafe configuration is rejected before any network calls',async()=>{
  assert.throws(()=>settings({...env,SPLUNK_INDICES:'a | head 3'}));
  assert.throws(()=>settings({...env,APIC_PLATFORM_URL:'http://api.invalid'}));
  assert.throws(()=>transport({...c.clients,token:{...c.clients.token,debugInsecure:true}},log));
  await assert.rejects(transport(c.clients,log)('analytics',new URL('http://example.invalid'),{}),/Unsafe/);
});

test('REST distinguishes absence, operational failure and found evidence without exposing rows',async t=>{
  const key=randomUUID();
  let mode=0;
  const send:Send=async source=>{
    if(source==='token') return grant;
    if(source==='analytics') return empty;
    if(mode===1) throw new Failure('offline');
    return mode===2?line({_raw:'PRIVATE'}):'';
  };
  const {app}=createApp(readConfig({SERVER_API_KEY:key}),log,c,send);
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>{server.close()});
  await once(server,'listening');
  const address=server.address();
  assert.ok(address && typeof address!=='string');
  for(const status of [404,502,200]){
    const response: Response = await fetch('http://127.0.0.1:'+address.port+'/api/analyze',{
      method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},
      body:JSON.stringify({transaction_id:'tx'})
    });
    assert.equal(response.status,status);
    const payload = await response.json();
    assert.doesNotMatch(JSON.stringify(payload),/PRIVATE/);
    if (status === 200) {
      assert.equal(payload.report_mode,'local_fallback');
      assert.equal(payload.llm.status,'disabled');
      assert.equal(payload.request_id,response.headers.get('x-request-id'));
      assert.match(payload.report,/Local analysis/);
      assert.deepEqual(payload.evidence,[{id:'S1',source:'splunk'}]);
    }
    mode++;
  }
});

test('client budget overrides, draft version and synthetic 401 recovery', async () => {
  const options = settings({...env, APIC_TOKEN_TIMEOUT_MS:'2000',APIC_TOKEN_MAX_RESPONSE_BYTES:'4096',
    APIC_SPEC_URL_TEMPLATE:'https://api.invalid/{org}/drafts/{draft-api-name}/{draft-api-version}'});
  assert.equal(options.clients.token.bytes,4096);
  assert.equal(options.clients.token.timeoutMs,2000);
  const paths:string[] = [];
  let attempts=0;
  const result=await createAcquisition(options,log,async(source,url)=>{
    if(source==='splunk') return line(row);
    if(source==='token') return grant;
    paths.push(url.pathname);
    if(!attempts++) throw new Failure('Expired',401);
    return spec;
  })('tx');
  assert.deepEqual(paths,['/org/drafts/billing/1','/org/drafts/billing/1']);
  assert.equal(result.coverage.management,'complete');
});

test('an incomplete Analytics page retains its evidence after a later failure',async()=>{
  const result=await createAcquisition(c,log,async(source,url)=>{
    if(source==='splunk') return '';
    if(source==='token') return grant;
    if(url.searchParams.get('offset')==='0')
      return JSON.stringify({total:2,events:[{global_transaction_id:'tx',datetime:url.searchParams.get('start')}]});
    throw new Failure('Unavailable',503);
  })('tx');
  assert.equal(result.events.length,1);
  assert.equal(result.coverage.analytics,'incomplete');
  assert.equal(result.outcome,'found');
});

test('WP4 dry run preserves REST fallback on both success and boundary rejection', async t => {
  const key = randomUUID();
  const marker = randomUUID();
  for (const [bytes,expected] of [['1','rejected'],['4096','completed']]) {
    const calls:string[] = [];
    const lines:string[] = [];
    const config = readConfig({SERVER_API_KEY:key,NODE_ENV:'test',LLM_DRY_RUN:'true',LLM_MAX_REQUEST_BYTES:bytes});
    const {app} = createApp(config,(...args)=>lines.push(JSON.stringify(args)),c,async(source,url)=>{
      calls.push(source);
      if (source === 'splunk') return line({...row,_raw:marker});
      if (source === 'token') return grant;
      return url.pathname.endsWith('document') ? spec : list;
    });
    const server = app.listen(0,'127.0.0.1');
    t.after(()=>{server.close()});
    await once(server,'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const response:Response = await fetch('http://127.0.0.1:'+address.port+'/api/analyze',{
      method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},
      body:JSON.stringify({transaction_id:'tx'})
    });
    assert.equal(response.status,200);
    const data = await response.json();
    assert.equal(data.report_mode,'local_fallback');
    assert.equal(data.llm.status,'disabled');
    assert.match(data.report,/API Connect status 400/);
    assert.deepEqual(calls,['splunk','token','management','management']);
    assert.equal(lines.filter(l=>l.includes('outbound.boundary.'+expected)).length,1);
    for (const value of [marker,key,'text/plain',c.APIC_TOKEN_PASSWORD])
      assert.ok(!JSON.stringify([data,lines]).includes(value));
  }
});

test('WP5 REST preserves Vertex content and local findings across failures',async t=>{
  const key=randomUUID(), secret=randomUUID();
  const report='  ## Analysis 😃\r\nAPI Connect rejected the request [S1].\n  ';
  const logs:string[]=[];
  let attempts=0;
  const cases = [
    [JSON.stringify({success:true,response:report,message:'ok'}),'success'],
    ['{"success":false,"response":"ignore"}','invalid_response'],
    ['{"success":true,"response":"  "}','invalid_response'],
    ['{"success":true,"response":1}','invalid_response'],
    ['{','invalid_response'],
    [new Failure('ABORT_ERR'),'timeout'],
    [new Failure('Response byte limit',200),'response_too_large'],
    [new Failure('HTTP 503',503),'upstream_error']
  ] as const;
  const config=readConfig({SERVER_API_KEY:key,LLM_URL:'https://vertex.invalid/test',LLM_API_KEY:secret});
  const {app}=createApp(config,(...args)=>logs.push(JSON.stringify(args)),c,async(source,url)=>{
    if (source==='splunk') return line({...row,_raw:'synthetic'});
    if (source==='token') return grant;
    return url.pathname.endsWith('document') ? spec : list;
  },async()=>{
    const reply=cases[attempts++]![0];
    if (reply instanceof Failure) throw reply;
    return reply;
  });
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>{server.close()});
  await once(server,'listening');
  const addr=server.address();
  assert.ok(addr && typeof addr!=='string');
  const base='http://127.0.0.1:'+addr.port;
  const headers={authorization:'Bearer '+key,'content-type':'application/json'};
  let evidence;
  for (const [,status] of cases) {
    const response=await fetch(base+'/api/analyze',{method:'POST',headers,body:'{"transaction_id":"tx"}'});
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.llm.status,status);
    if(status==='success'){
      assert.equal(data.report_mode,'llm');
      assert.equal(data.report,report);
      evidence=data.evidence;
      assert.ok(evidence.length);
    } else {
      assert.equal(data.report_mode,'local_fallback');
      assert.match(data.report,/API Connect status 400/);
      assert.deepEqual(data.evidence,evidence);
    }
  }
  config.LLM_MAX_REQUEST_BYTES=1;
  const blocked=await fetch(base+'/api/analyze',{method:'POST',headers,body:'{"transaction_id":"tx"}'});
  assert.equal((await blocked.json()).llm.status,'request_too_large');
  assert.equal(attempts,cases.length);
  const metrics=await (await fetch(base+'/metrics',{headers})).text();
  assert.match(metrics,/support_bot_llm_fallbacks_total 8/);
  assert.match(metrics,/support_bot_boundary_rejections_total 1/);
  assert.match(metrics,/support_bot_llm_outcomes_total\{outcome="success"\} 1/);
  assert.ok(logs.some(line=>line.includes('llm.response.invalid')));
  for (const value of [key,secret,'Analysis 😃']) assert.ok(!logs.join('').includes(value));
});
