import { z } from 'zod';
import { object } from '../acquisition/events.js';
import type { Logger } from '../observability/log.js';
import { instructions, type LlmContext } from './context.js';

// Only finite technical categories and generated references cross this boundary.
// Free text, field names, URLs and original identifiers remain request-local.
const signals = ['timeout','connection_refused','missing_field','invalid_format','soap_fault'] as const;
type Signal = typeof signals[number];
const coverage = z.enum(['complete','incomplete','unavailable','skipped']);
const eventId = z.string().regex(/^[SA][1-9]\d{0,8}$/);
const evidence = z.object({
  observations: z.array(z.object({
    id:eventId, stage:z.enum(['API Connect','ACE','Backend','Unclassified']),
    code:z.string().regex(/^[1-5]\d\d$/).optional(), failure:z.boolean(),
    signals:z.array(z.enum(signals)), omitted:z.boolean()
  }).strict()),
  coverage:z.object({splunk:coverage,analytics:coverage,management:coverage}).strict(),
  uncertainty:z.object({
    conflicts:z.boolean(), missingStages:z.array(z.enum(['API Connect','ACE','Backend'])),
    orderUnconfirmed:z.boolean(), correlationUnconfirmed:z.boolean(),
    additionalWarnings:z.number().int().nonnegative()
  }).strict(),
  contract:z.object({
    status:z.enum(['VALID','INVALID','INSUFFICIENT_INFORMATION','NOT_APPLICABLE']),
    evidence:z.array(z.union([eventId,z.literal('M1')])),
    finding:z.enum(['missing_property','type','length','bounds','enum','unconfirmed','none']),
    method:z.enum(['get','post','put','patch','delete','options','head','trace']).optional(),
    bodyType:z.enum(['object','array','string','number','integer','boolean','null']).optional(),
    requiredCount:z.number().int().nonnegative().optional(),
    responseCodes:z.array(z.string().regex(/^(?:[1-5](?:\d\d|XX)|default)$/))
  }).strict()
}).strict();

const technical = /^(?:error_message|message|reason|error|errors|fault|faultstring|detail|details|body|request_body|response_body|payload|envelope)$/i;
const credential = /(?:authorization|cookie|password|secret|token|api[-_]?key|private[-_]?key)/i;
function summarize(details: unknown[]) {
  const facts = new Set<Signal>();
  let omitted = false;

  function visit(value: unknown, depth: number) {
    if (value == null) return;
    if (depth > 32) { omitted = true; return; }
    if (Array.isArray(value)) {
      for (const item of value) visit(item,depth+1);
    } else if (object(value)) {
      for (const [key,child] of Object.entries(value)) {
        if (credential.test(key) || !technical.test(key)) omitted = true;
        else visit(child,depth+1);
      }
    } else if (typeof value === 'string') {
      const text = value.trim();
      if (!text) return;
      if (text.startsWith('{') || text.startsWith('[')) {
        try { visit(JSON.parse(text),depth+1); }
        catch { omitted = true; }
        return;
      }
      if (text.startsWith('<')) {
        // Recognize a small, attribute-free XML subset. Never resolve entities.
        // Discard all extracted facts on malformed or unsupported markup.
        const tags:string[] = [];
        const leaves:string[] = [];
        let roots = 0;
        for (const part of text.split(/(<[^>]*>)/)) {
          if (!part.trim()) continue;
          if (!part.startsWith('<')) {
            if (!tags.length || /[<&>]/.test(part)) { omitted = true; return; }
            if (tags.every(tag => technical.test(tag.split(':').at(-1)!))) leaves.push(part);
            else omitted = true;
            continue;
          }
          const match = /^<(\/?)([A-Za-z_][\w.:-]*)>$/.exec(part);
          if (!match) { omitted = true; return; }
          if (match[1]) {
            if (tags.pop() !== match[2]) { omitted = true; return; }
          } else {
            if (!tags.length) roots++;
            if (tags.length >= 32) { omitted = true; return; }
            tags.push(match[2]!);
            if (!technical.test(match[2]!.split(':').at(-1)!)) omitted = true;
          }
        }
        if (roots !== 1 || tags.length) { omitted = true; return; }
        if (/<(?:\w+:)?Fault>/.test(text)) facts.add('soap_fault');
        for (const leaf of leaves) visit(leaf,depth+1);
        return;
      }
      if (/\b(?:basic|bearer)\s+[a-z0-9._~+/-]{8,}|(?:password|token|secret|api[-_]?key)\s*[:=]/i.test(text)) {
        omitted = true;
        return;
      }
      // Match diagnostic phrases, never copy substrings into the attachment.
      if (/\b(timeout|timed out|ETIMEDOUT)\b/i.test(text)) facts.add('timeout');
      else if (/\b(connection refused|ECONNREFUSED)\b/i.test(text)) facts.add('connection_refused');
      else if (/\bmissing (?:required )?(?:field|header|property)\b/i.test(text)) facts.add('missing_field');
      else if (/\binvalid (?:format|json|xml)\b/i.test(text)) facts.add('invalid_format');
      else omitted = true;
    } else omitted = true;
  }
  for (const item of details) visit(item,0);
  return {signals:[...facts],omitted};
}

function minimize(ctx:LlmContext) {
  const {operation,schema,status,reason} = ctx.contract;
  const finding = status === 'INSUFFICIENT_INFORMATION' ? 'unconfirmed' :
    status !== 'INVALID' ? 'none' :
    reason.includes('missing') ? 'missing_property' : reason.includes('type') ? 'type' :
    reason.includes('length') ? 'length' : reason.includes('Numeric') ? 'bounds' :
    reason.includes('enumeration') ? 'enum' : 'unconfirmed';
  return {
    observations:ctx.observations.map(({id,stage,code,failure,details}) =>
      ({id,stage,code,failure,...summarize(details)})),
    coverage:ctx.coverage,
    uncertainty:{
      conflicts:ctx.conflicts.length > 0,
      missingStages:['API Connect','ACE','Backend'].filter(stage => !ctx.observations.some(o => o.stage === stage)),
      orderUnconfirmed:ctx.warnings.some(w => w.includes('timestamps')),
      correlationUnconfirmed:ctx.warnings.some(w => w.includes('correlation')),
      additionalWarnings:ctx.warnings.length
    },
    contract:{
      status, finding, evidence:ctx.contract.evidence, method:operation?.method,
      bodyType:schema?.type, requiredCount:Array.isArray(schema?.required) ? schema.required.length : undefined,
      responseCodes:object(operation?.responses)
        ? Object.keys(operation.responses).filter(code => /^(?:[1-5](?:\d\d|XX)|default)$/.test(code)) : []
    }
  };
}

declare const safe: unique symbol;
// The immutable serialized string is the only body type for the future connector.
export type SafeLlmPayload = string & {readonly [safe]:true};
export type Preparation = {ok:true; body:SafeLlmPayload} |
  {ok:false; reason:'unsafe_content'|'request_too_large'};

export function preparePayload(ctx:LlmContext, maxBytes:number, log:Logger,
                               knownSecrets:readonly string[] = []):Preparation {
  const start = performance.now();
  function reject(reason:'unsafe_content'|'request_too_large'):Preparation {
    log('outbound.boundary.rejected','Local report retained',{reason,duration_ms:performance.now()-start},'WARN');
    return {ok:false,reason};
  }
  try {
    const attachment = JSON.stringify(minimize(ctx));
    const data = Buffer.from(attachment,'utf8').toString('base64');
    const body = JSON.stringify({text:ctx.instructions,files:[{mimeType:'text/plain',data}]});
    const bytes = Buffer.byteLength(body);
    if (!Number.isSafeInteger(maxBytes) || bytes > maxBytes) return reject('request_too_large');

    // Verify the actual serialized attachment and envelope together, without
    // re-sanitizing, reserializing or exposing the original context to a client.
    const wire = z.object({
      text:z.literal(instructions),
      files:z.tuple([z.object({mimeType:z.literal('text/plain'),data:z.literal(data)}).strict()])
    }).strict().parse(JSON.parse(body));
    const decoded = Buffer.from(wire.files[0].data,'base64').toString('utf8');
    if (decoded !== attachment ||
        knownSecrets.some(s => s.length >= 8 && (body.includes(s) || decoded.includes(s))))
      return reject('unsafe_content');
    const checked = evidence.safeParse(JSON.parse(decoded));
    if (!checked.success) return reject('unsafe_content');
    const omitted = checked.data.observations.filter(o => o.omitted).length;
    log('outbound.boundary.completed','Prepared local payload',{bytes,omitted,duration_ms:performance.now()-start});
    return {ok:true,body:body as SafeLlmPayload};
  } catch {
    return reject('unsafe_content');
  }
}
