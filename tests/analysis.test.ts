import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, type Row } from '../src/acquisition/events.js';
import { checkRequest } from '../src/analysis/contract.js';
import { analyzeTransaction, localReport } from '../src/analysis/index.js';

const request = {
  api_ref:'orders:1', request_method:'POST', uri_path:'/orders/17?test=true',
  request_content_type:'application/json; charset=utf-8',request_body:{items:[{amount:2}]},
  global_transaction_id:'tx',status:400,_time:1
};
const schema = {
  type:'object',required:['items'],properties:{
    items:{type:'array',items:{$ref:'#/components/schemas/Item'}}
  }
};
function document(body:Row = schema) {
  return {
    openapi:'3.0.3',info:{version:'1'},components:{schemas:{
      Item:{type:'object',required:['amount'],properties:{amount:{type:'integer',minimum:1}}}
    }},
    paths:{'/orders/{id}':{post:{requestBody:{content:{'application/json':{schema:body}}}}}}
  };
}
function acquired() {
  return {
    events:[normalize({step:'ACE',_time:2,global_transaction_id:'tx',status:502},'S1'),
      normalize(request,'S2'),normalize({step:'backend',_time:3,global_transaction_id:'tx',status:503},'S3')],
    api:{reason:'resolved' as const,name:'orders',version:'1'},spec:document(),
    outcome:'found',start:'',end:'',warnings:[] as string[],
    coverage:{splunk:'complete',management:'complete',analytics:'skipped'} as const
  };
}

test('chronological facts, multiple failure signals and request validation retain evidence without mutation',async()=>{
  const input = acquired();
  const before = structuredClone(input);
  const analysis = (await analyzeTransaction(input));
  assert.deepEqual(analysis.chain.map(e=>e.id),['S2','S1','S3']);
  assert.deepEqual(analysis.failures.map(e=>e.code),['400','502','503']);
  assert.equal(analysis.contract.status,'VALID');
  assert.deepEqual(analysis.warnings,[]);
  const output = localReport(analysis);
  assert.match(output.report,/S2, M1/);
  assert.match(output.report,/Root cause unverified/);
  assert.equal(output.status,'complete');
  assert.deepEqual(input,before);
});

test('nested required and bounds violations are reported without echoing original content',async()=>{
  for (const body of [{items:[{}]},{items:[{amount:0}]},{items:[{amount:'PRIVATE'}]}]) {
    const input = acquired();
    input.events[1] = normalize({...request,request_body:body},'S2');
    const result = (await analyzeTransaction(input));
    assert.equal(result.contract.status,'INVALID');
    assert.doesNotMatch(JSON.stringify(localReport(result)),/PRIVATE|request_body|components/);
  }
});

test('missing evidence, invalid JSON, ambiguous paths and unsupported references stay inconclusive',async()=>{
  const event=normalize(request,'S1');
  const ambiguous=document();
  Object.assign(ambiguous.paths,{'/orders/{other}':ambiguous.paths['/orders/{id}']});
  for (const result of await Promise.all([
    checkRequest(event,ambiguous,'1'),
    checkRequest(event,document(),'2'),
    checkRequest(event,document({$ref:'https://example.invalid/schema'}),'1'),
    checkRequest(event,document({$ref:'#/paths/missing'}),'1'),
    checkRequest(event,document({oneOf:[]}),'1'),
    checkRequest(normalize({...request,request_body:'{'},'S1'),document(),'1'),
    checkRequest(normalize({...request,request_content_type:null},'S1'),document(),'1'),
    checkRequest(normalize({request_method:'POST',uri_path:'/orders/17',content_type:'application/json'},'S1'),document(),'1')
  ])) assert.equal(result.status,'INSUFFICIENT_INFORMATION');
});

test('exact paths take priority and body validation can be inapplicable',async()=>{
  const spec = document();
  Object.assign(spec.paths,{'/orders/17':{post:{responses:{}}}});
  assert.equal((await checkRequest(normalize(request,'S1'),spec,'1')).status,'NOT_APPLICABLE');
});

test('Swagger 2.0 uses local definitions and JSON media type',async()=>{
  const spec={swagger:'2.0',info:{version:'1'},consumes:['application/json'],
    definitions:{Order:{type:'object',required:['items']}},
    paths:{'/orders/{id}':{post:{parameters:[{in:'body',schema:{$ref:'#/definitions/Order'}}]}}}};
  assert.equal((await checkRequest(normalize(request,'S1'),spec,'1')).status,'VALID');
});

test('conflicting correlation and duplicate request candidates prevent attribution',async()=>{
  const input=acquired();
  input.events.push(normalize({...request,global_transaction_id:'other'},'A1'));
  const result=(await analyzeTransaction(input));
  assert.equal(result.contract.status,'INSUFFICIENT_INFORMATION');
  assert.deepEqual(result.conflicts,['global_transaction_id']);
  assert.equal(localReport(result).status,'partial');
  input.events[3]=normalize(request,'A1');
  assert.equal((await analyzeTransaction(input)).contract.status,'INSUFFICIENT_INFORMATION');
});

test('Ajv validates compositions, formats, bounds and arrays on original JSON',async()=>{
  const rule={type:'object',additionalProperties:false,properties:{
    accountId:{type:'string',pattern:'^[0-9]{3}-[0-9]{6}$'},
    date:{type:'string',format:'date'},
    prices:{type:'array',minItems:2,maxItems:3,uniqueItems:true,
      items:{type:'number',multipleOf:2,exclusiveMinimum:0,exclusiveMaximum:10}},
    mode:{allOf:[{anyOf:[{const:'a'},{const:'b'}]},{oneOf:[{const:'a'},{const:'c'}]}]}
  }};
  const spec={...document(rule),openapi:'3.1.0'};
  const body={accountId:'122-333386',date:'2026-01-31',prices:[2,4],mode:'a'};
  const check=(request_body:Row)=>checkRequest(normalize({...request,request_body},'S1'),spec,'1');
  assert.equal((await check(body)).status,'VALID');
  const result=await check({accountId:'12******86',date:'2026-02-30',prices:[0,3,3,10],mode:'d',other:true});
  assert.equal(result.status,'INVALID');
  assert.ok('violations' in result);
  const errors=result.violations.map(v=>v.keyword);
  for (const keyword of ['pattern','format','multipleOf','exclusiveMinimum','exclusiveMaximum',
    'uniqueItems','maxItems','oneOf','anyOf','additionalProperties']) assert.ok(errors.includes(keyword),keyword);
});

test('unknown formats and remote refs preserve independent violations and mark partial coverage',async()=>{
  const spec=document({type:'object',properties:{items:{type:'array',minItems:2},other:{$ref:'https://example.invalid/schema'},
    field:{type:'string',format:'custom-format'}}});
  const result=await checkRequest(normalize(request,'S1'),spec,'1');
  assert.equal(result.status,'INVALID');
  assert.ok('partial' in result && result.partial);
  assert.match(result.reason,/minItems/);
});

test('OpenAPI 3.0 supports nullable, boolean exclusive bounds and request readOnly semantics',async()=>{
  const spec=document({type:'object',required:['serverId'],properties:{serverId:{type:'string',readOnly:true},
    n:{type:'number',nullable:true,minimum:1,exclusiveMinimum:true}}});
  for (const n of [null,1,2]) {
    const result=await checkRequest(normalize({...request,request_body:{n}},'S1'),spec,'1');
    assert.equal(result.status,n===1?'INVALID':'VALID');
  }
});
