import { createRequire } from 'node:module';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import type { Options, ErrorObject } from 'ajv';

type Row = Record<string,unknown>;
type Result = {
  status:'INVALID'|'VALID'|'INSUFFICIENT_INFORMATION';
  reason:string;
  partial:boolean;
  violations:{keyword:string;instancePath:string;schemaPath:string}[];
};
const incomplete:Result = {status:'INSUFFICIENT_INFORMATION',reason:'The schema could not be fully evaluated.',partial:true,violations:[]};
const object = (v:unknown):v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const require = createRequire(import.meta.url);

function evaluate(root:Row, schema:unknown, value:unknown):Result {
  const modern = String(root.openapi).startsWith('3.1.');
  const Validator = require(modern ? 'ajv/dist/2020' : 'ajv-draft-04') as new(options:Options)=>import('ajv').Ajv;
  const ajv = new Validator({strict:false,allErrors:true,ownProperties:true,logger:false});
  require('ajv-formats')(ajv);
  ajv.addFormat('int32',{type:'number',validate:n=>Number.isInteger(n) && n>=-2147483648 && n<=2147483647});
  ajv.addFormat('int64',{type:'number',validate:Number.isInteger});
  for (const name of ['float','double','password','binary']) ajv.addFormat(name,true);

  const definitions:Row = Object.create(null);
  const refs = new Map<string,string>();
  let gaps = 0;
  function pointer(ref:unknown) {
    if (typeof ref !== 'string' || !ref.startsWith('#/')) return;
    let target:unknown = root;
    for (const part of ref.slice(2).split('/')) {
      const key = part.replaceAll('~1','/').replaceAll('~0','~');
      if (!object(target) || !Object.hasOwn(target,key)) return;
      target = target[key];
    }
    return target;
  }
  // Compile only reachable schemas. An unresolved constraint is relaxed and
  // recorded so independent violations survive without a false VALID result.
  function adapt(input:unknown):Row|boolean {
    if (modern && typeof input === 'boolean') return input;
    if (!object(input)) { gaps++; return {}; }
    const out:Row = Object.create(null);
    const start = gaps;
    for (const [key,child] of Object.entries(input)) {
      if (key === '$ref') {
        const target = pointer(child);
        if (typeof child !== 'string' || target === undefined) { gaps++; continue; }
        if (!refs.has(child)) {
          const name = 'ref'+refs.size;
          refs.set(child,name);
          definitions[name] = adapt(target);
        }
        out.$ref = '#/definitions/'+refs.get(child);
      } else if (['definitions','$defs'].includes(key)) continue;
      else if (key === 'dependencies' && !modern && object(child)) {
        out[key] = Object.fromEntries(Object.entries(child).map(([k,v])=>[k,Array.isArray(v) ? v : adapt(v)]));
      }
      else if (['properties','patternProperties','dependentSchemas'].includes(key) && object(child)) {
        out[key] = Object.fromEntries(Object.entries(child).map(([k,v])=>[k,adapt(v)]));
      } else if (['oneOf','allOf','anyOf','prefixItems'].includes(key) && Array.isArray(child)) {
        if (!child.length) { gaps++; continue; }
        const before = gaps;
        const branches = child.map(adapt);
        if (key === 'oneOf' && gaps !== before) continue;
        out[key] = branches;
      } else if (['items','additionalProperties','contains','propertyNames','not','if','then','else','unevaluatedItems','unevaluatedProperties'].includes(key)) {
        const before = gaps;
        const sub = typeof child === 'boolean' ? child : adapt(child);
        if (key !== 'not' || before === gaps) out[key] = sub;
      } else if (key === 'required' && Array.isArray(child) && object(input.properties)) {
        const props = input.properties;
        const required = child.filter(k=>{
          const prop = props[k];
          const resolved = object(prop) && prop.$ref ? pointer(prop.$ref) : prop;
          return !object(resolved) || resolved.readOnly !== true;
        });
        if (required.length) out.required = required;
      } else if (key === 'format' && (typeof child !== 'string' || !Object.hasOwn(ajv.formats,child))) gaps++;
      else if (key === 'pattern' && typeof child === 'string') {
        try { new RegExp(child,'u'); out.pattern=child; } catch { gaps++; }
      } else if (key === 'x-nullable' && !modern) out.nullable=child;
      else if (key === 'nullable' && modern) gaps++;
      else if (key === '$schema' || key === '$id' || key === 'id' || key === '$async') continue;
      else if (key.startsWith('x-') || ['example','examples','readOnly','writeOnly','deprecated','xml','externalDocs','discriminator'].includes(key)) continue;
      else if (!ajv.getKeyword(key)) gaps++;
      else out[key] = child;
    }
    if (gaps !== start) {
      // Negation, conditionals and exclusive choice are not monotone.
      delete out.if; delete out.then; delete out.else;
      delete out.maxContains;
    }
    return out;
  }

  if (!object(schema) && !(modern && typeof schema === 'boolean')) return incomplete;
  const rule = adapt(schema);
  const compiled = ajv.compile({definitions,allOf:[rule]});
  const passed = compiled(value);
  const violations = (compiled.errors ?? []).map(({keyword,instancePath,schemaPath}:ErrorObject)=>
    ({keyword,instancePath,schemaPath}));
  if (passed) return gaps ? incomplete : {status:'VALID',reason:'The observed JSON request satisfies the selected schema.',partial:false,violations};
  const keywords = [...new Set(violations.map(v=>v.keyword))];
  const reason = keywords.includes('required') ? 'A required request property is missing.' : 'Request schema violation.';
  return {status:'INVALID',reason:reason+' Constraints: '+keywords.join(', ')+'.',partial:gaps>0,violations};
}

if (parentPort && workerData?.task === 'request-schema') {
  try { parentPort.postMessage(evaluate(workerData.root,workerData.schema,workerData.value)); }
  catch { parentPort.postMessage(incomplete); }
}

// Isolate schema compilation and untrusted regular expressions from HTTP work.
export async function validate(root:Row,schema:unknown,value:unknown):Promise<Result> {
  try {
    const worker = new Worker(new URL(import.meta.url), {
      workerData:{task:'request-schema',root,schema,value},execArgv:[]
    });
    return await new Promise<Result>(resolve=>{
      worker.once('message',resolve);
      worker.once('error',()=>resolve(incomplete));
      worker.once('exit',()=>resolve(incomplete));
    });
  } catch { return incomplete; }
}
