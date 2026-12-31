import { createRequire } from 'node:module';
import { z } from 'zod';
import { object } from '../acquisition/events.js';
import type { Logger } from '../observability/log.js';
import { instructions, type LlmContext } from './context.js';

declare const safe: unique symbol;
export type SafeLlmPayload = string & {readonly [safe]:true};
export type Preparation = {ok:true; body:SafeLlmPayload} |
  {ok:false; reason:'unsafe_content'|'request_too_large'};

const removed = '[REDACTED]';
const omitted = '[OMITTED]';
const credential = /^(?:authorization|xauthtoken|xaccesstoken|sessionid|apikey|authorizationheader|proxyauthorization|cookie|setcookie|password|passwd|pwd|(?:access|refresh|id|auth|session)?token|(?:x|server|llm)?apikey|clientsecret|secret|privatekey|credential[s]?)$/i;
const normalizeKey = (key:string) => key.split(':').at(-1)!.replace(/[-_.\s]/g,'').toLowerCase();
const auth = /\b(Bearer|Basic)\s+(?!in(?:\s|$))([a-z0-9._~+/-]+=*)/gi;
const assignment = /(\b(?:password|passwd|pwd|(?:access|refresh|id|auth)?[-_]?token|(?:x[-_]?)?api[-_]?key|client[-_]?secret|secret)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&"'<>]+)/gi;
const header = /(\b(?:authorization|proxy-authorization|cookie|set-cookie)["']?\s*[:=]\s*)[^\r\n]+/gi;
const privateKey = /-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?-----END [\w ]*PRIVATE KEY-----/g;

function protectText(text:string, secrets:readonly string[]) {
  let result = text;
  for (const secret of secrets) {
    if (secret && (secret.length >= 8 || result === secret)) result = result.replaceAll(secret,removed);
  }
  return result.replace(privateKey,removed).replace(header,'$1'+removed)
    .replace(auth,'$1 '+removed).replace(assignment,'$1'+removed)
    .replace(/(https?:\/\/)[^/\s@]+@/gi,'$1'+removed+'@');
}

// saxes 6 ships unconstrained generic declarations incompatible with TS 5.9.
// Describe the CommonJS surface used here instead of skipping library checks.
interface XmlReader {
  on(event:'opentag', handle:(tag:{name:string;attributes:Record<string,string>})=>void):void;
  on(event:'doctype'|'text'|'cdata'|'closetag', handle:(value:string)=>void):void;
  write(text:string):XmlReader;
  close():void;
}
const { SaxesParser } = createRequire(import.meta.url)('saxes') as {SaxesParser:new()=>XmlReader};

type Element = {tag:string; attributes:Record<string,string>; content:unknown[]};

// Represent XML as ordered data. No DTD, entity fetching or execution.
function parseXml(text:string, sensitive:(key:string)=>boolean, mask:(key:string,value:unknown)=>unknown) {
  const parser = new SaxesParser();
  const stack: Element[] = [];
  let root: Element | undefined;
  parser.on('doctype',()=>{ throw new Error('Unsupported DTD'); });
  parser.on('opentag',tag=>{
    const node:Element = {tag:tag.name,attributes:tag.attributes,content:[]};
    if (!stack.length) root = node;
    stack.push(node);
  });
  function append(value:string) {
    if (value.trim()) stack.at(-1)?.content.push(value);
  }
  parser.on('text',append);
  parser.on('cdata',append);
  parser.on('closetag',()=>{
    const node = stack.pop()!;
    if (sensitive(node.tag)) {
      node.attributes = {};
      node.content = node.content.map(value => mask(node.tag,value));
    }
    stack.at(-1)?.content.push(node);
  });
  parser.write(text).close();
  return root;
}

export function middleMask(text:string):string {
  const chars = Array.from(text);
  const edge = Math.min(Math.round(chars.length / 6), Math.max(0, Math.floor((chars.length-1)/2)));
  return chars.map((char,i) => i < edge || i >= chars.length-edge ? char : '*').join('');
}

function prepareEvidence(ctx:LlmContext, secrets:readonly string[], fields:readonly string[]) {
  const classified = new Set(fields.map(normalizeKey));
  const sensitive = (key:string) => credential.test(normalizeKey(key)) || classified.has(normalizeKey(key));
  function mask(key:string,value:unknown):unknown {
    if (credential.test(normalizeKey(key))) return removed;
    if (Array.isArray(value)) return value.map(item=>mask(key,item));
    if (value == null) return value;
    if (typeof value !== 'string' && typeof value !== 'number') return removed;
    const text = String(value);
    return protectText(text,secrets) === text ? middleMask(text) : removed;
  }
  let omissions = 0;
  function gap() { omissions++; return omitted; }
  function visit(value:unknown, schema = false, properties = false):unknown {
    if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
    if (Array.isArray(value)) return value.map(item=>visit(item,schema));
    if (typeof value === 'string') {
      const text = value.trim();
      if (secrets.some(s => s && value === s)) return removed;
      if (!schema && (text.startsWith('{') || /^\[\s*(?:[{"\d\[\]-]|true|false|null)/.test(text))) {
        try { return visit(JSON.parse(text)); } catch { return gap(); }
      }
      if (!schema && text.startsWith('<')) {
        try { return visit(parseXml(text,sensitive,mask)); } catch { return gap(); }
      }
      if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) return gap();
      return protectText(value,secrets);
    }
    if (!object(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null))
      return gap();
    const copy = Object.create(null) as Record<string,unknown>;
    const headerPair = !schema && typeof value.name === 'string' && sensitive(value.name);
    const protectedParameter = schema && typeof value.name === 'string' && sensitive(value.name);
    for (const [key,child] of Object.entries(value)) {
      const name = protectText(key,secrets);
      if (Object.hasOwn(copy,name)) { gap(); continue; }
      const example = schema && ['example','examples','default','enum'].includes(key) && !properties;
      if (!properties && sensitive(key)) copy[name] = mask(key,child);
      else if ((headerPair && key === 'value') || (protectedParameter && example))
        copy[name] = mask(String(value.name),child);
      else if ((properties && sensitive(key) || protectedParameter && key === 'schema') && object(child)) {
        const field = properties ? key : String(value.name);
        const annotated = {...child};
        for (const sample of ['example','examples','default','enum'])
          if (Object.hasOwn(annotated,sample)) annotated[sample] = mask(field,annotated[sample]);
        copy[name] = visit(annotated,true);
      } else copy[name] = visit(child,schema && !example,schema && key === 'properties');
    }
    return copy;
  }
  const observations = ctx.observations.map(({id,stage,code,failure,details})=>{
    const before = omissions;
    const cleaned = visit(details);
    return {id,stage,code,failure,details:cleaned,omitted:omissions>before};
  });
  const {specification,...contract} = ctx.contract;
  const attachment = JSON.stringify({
    observations, coverage:ctx.coverage, conflicts:visit(ctx.conflicts), warnings:visit(ctx.warnings),
    contract:{...contract,violations:visit(contract.violations),reason:visit(contract.reason),specification:visit(specification,true)}, omissions
  });
  return {attachment,omissions};
}

const ref = z.string().regex(/^[SA][1-9]\d*$/);
const coverage = z.enum(['complete','incomplete','unavailable','skipped']);
const evidence = z.object({
  observations:z.array(z.object({
    id:ref, stage:z.enum(['API Connect','ACE','Backend','Unclassified']),
    code:z.string().regex(/^[1-5]\d\d$/).optional(),failure:z.boolean(),omitted:z.boolean(),details:z.unknown()
  }).strict()),
  coverage:z.object({splunk:coverage,analytics:coverage,management:coverage}).strict(),
  warnings:z.array(z.string()),conflicts:z.array(z.string()),omissions:z.number().int().nonnegative(),
  contract:z.object({
    status:z.enum(['VALID','INVALID','INSUFFICIENT_INFORMATION','NOT_APPLICABLE']),
    violations:z.array(z.object({keyword:z.string(),instancePath:z.string(),schemaPath:z.string()}).strict()),
    evidence:z.array(z.union([ref,z.literal('M1')])),reason:z.string(),specification:z.unknown()
  }).strict()
}).strict();

export function preparePayload(ctx:LlmContext, maxBytes:number, log:Logger,
                               knownSecrets:readonly string[] = [], classifiedFields:readonly string[] = [],
                               responseBytes = 2097152):Preparation {
  const start = performance.now();
  function reject(reason:'unsafe_content'|'request_too_large'):Preparation {
    log('outbound.boundary.rejected','Local report retained',{reason,duration_ms:performance.now()-start},'WARN');
    return {ok:false,reason};
  }
  try {
    const {attachment,omissions} = prepareEvidence(ctx,knownSecrets,classifiedFields);
    const data = Buffer.from(attachment,'utf8').toString('base64');
    const limit = responseBytes === 2097152 ? '2 MiB' : responseBytes + ' bytes';
    const prompt = (text:string) => text.replace('2 MiB',limit);
    const body = JSON.stringify({text:prompt(ctx.instructions),files:[{mimeType:'text/plain',data}]});
    const bytes = Buffer.byteLength(body);
    if (!Number.isSafeInteger(maxBytes) || bytes > maxBytes) return reject('request_too_large');
    const wire = z.object({
      text:z.literal(prompt(instructions)),
      files:z.tuple([z.object({mimeType:z.literal('text/plain'),data:z.literal(data)}).strict()])
    }).strict().parse(JSON.parse(body));
    const decoded = Buffer.from(wire.files[0].data,'base64').toString('utf8');
    if (decoded !== attachment || knownSecrets.some(s => s.length >= 8 &&
        (body.includes(s) || decoded.includes(JSON.stringify(s).slice(1,-1))))) return reject('unsafe_content');
    const checked = evidence.safeParse(JSON.parse(decoded, (key, value) => {
      // Inspect semantic strings after JSON unescaping. Never repair a failed payload.
      for (const text of [key,value]) {
        if (typeof text !== 'string') continue;
        if (/-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:Bearer|Basic)\s+[a-z0-9._~+/-]{8,}/i.test(text))
          throw new Error('Unresolved credential');
      }
      return value;
    }));
    if (!checked.success) return reject('unsafe_content');
    log('outbound.boundary.completed','Prepared local payload',{bytes,omissions,duration_ms:performance.now()-start});
    return {ok:true,body:body as SafeLlmPayload};
  } catch {
    return reject('unsafe_content');
  }
}
