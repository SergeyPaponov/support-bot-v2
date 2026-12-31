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

test('chronological facts, multiple failure signals and request validation retain evidence without mutation',()=>{
  const input = acquired();
  const before = structuredClone(input);
  const analysis = analyzeTransaction(input);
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

test('nested required and bounds violations are reported without echoing original content',()=>{
  for (const body of [{items:[{}]},{items:[{amount:0}]},{items:[{amount:'PRIVATE'}]}]) {
    const input = acquired();
    input.events[1] = normalize({...request,request_body:body},'S2');
    const result = analyzeTransaction(input);
    assert.equal(result.contract.status,'INVALID');
    assert.doesNotMatch(JSON.stringify(localReport(result)),/PRIVATE|request_body|components/);
  }
});

test('missing evidence, invalid JSON, ambiguous paths and unsupported references stay inconclusive',()=>{
  const event=normalize(request,'S1');
  const ambiguous=document();
  Object.assign(ambiguous.paths,{'/orders/{other}':ambiguous.paths['/orders/{id}']});
  for (const result of [
    checkRequest(event,ambiguous,'1'),
    checkRequest(event,document(),'2'),
    checkRequest(event,document({$ref:'https://example.invalid/schema'}),'1'),
    checkRequest(event,document({$ref:'#/paths/missing'}),'1'),
    checkRequest(event,document({oneOf:[]}),'1'),
    checkRequest(normalize({...request,request_body:'{'},'S1'),document(),'1'),
    checkRequest(normalize({...request,request_content_type:null},'S1'),document(),'1'),
    checkRequest(normalize({request_method:'POST',uri_path:'/orders/17',content_type:'application/json'},'S1'),document(),'1')
  ]) assert.equal(result.status,'INSUFFICIENT_INFORMATION');
});

test('exact paths take priority and body validation can be inapplicable',()=>{
  const spec = document();
  Object.assign(spec.paths,{'/orders/17':{post:{responses:{}}}});
  assert.equal(checkRequest(normalize(request,'S1'),spec,'1').status,'NOT_APPLICABLE');
});

test('Swagger 2.0 uses local definitions and JSON media type',()=>{
  const spec={swagger:'2.0',info:{version:'1'},consumes:['application/json'],
    definitions:{Order:{type:'object',required:['items']}},
    paths:{'/orders/{id}':{post:{parameters:[{in:'body',schema:{$ref:'#/definitions/Order'}}]}}}};
  assert.equal(checkRequest(normalize(request,'S1'),spec,'1').status,'VALID');
});

test('conflicting correlation and duplicate request candidates prevent attribution',()=>{
  const input=acquired();
  input.events.push(normalize({...request,global_transaction_id:'other'},'A1'));
  const result=analyzeTransaction(input);
  assert.equal(result.contract.status,'INSUFFICIENT_INFORMATION');
  assert.deepEqual(result.conflicts,['global_transaction_id']);
  assert.equal(localReport(result).status,'partial');
  input.events[3]=normalize(request,'A1');
  assert.equal(analyzeTransaction(input).contract.status,'INSUFFICIENT_INFORMATION');
});
