import { object, type Evidence, type Row } from '../acquisition/events.js';

type Status = 'VALID' | 'INVALID' | 'INSUFFICIENT_INFORMATION' | 'NOT_APPLICABLE';
type Check = { status: Status; reason: string };
const unknown = (reason: string): Check => ({status:'INSUFFICIENT_INFORMATION',reason});
const invalid = (reason: string): Check => ({status:'INVALID',reason});
const valid: Check = {status:'VALID',reason:'The observed JSON request satisfies the selected schema.'};

// Follow only local JSON pointers. External, cyclic and unresolved references
// leave the result uncertain. Never load documents from schema-supplied URLs.
function resolve(root: Row, input: unknown): Row | undefined {
  let node = input;
  const seen = new Set<string>();
  while (object(node) && Object.hasOwn(node,'$ref')) {
    const ref = node.$ref;
    if (typeof ref !== 'string' || !ref.startsWith('#/') || seen.has(ref) ||
        seen.size >= 64 || Object.keys(node).some(k => !['$ref','description','summary'].includes(k))) return;
    seen.add(ref);
    node = root;
    for (const part of ref.slice(2).split('/')) {
      const key = part.replaceAll('~1','/').replaceAll('~0','~');
      if (!object(node) || !Object.hasOwn(node,key)) return;
      node = node[key];
    }
  }
  return object(node) ? node : undefined;
}

const supported = new Set(['type','properties','required','items','enum','minimum','maximum',
  'minLength','maxLength','description','title','example','default','nullable','readOnly','writeOnly']);

function validate(root: Row, schema: unknown, value: unknown, depth = 0): Check {
  const rule = resolve(root,schema);
  if (!rule || depth > 48) return unknown('Unresolved or deeply nested schema.');
  if (Object.keys(rule).some(key => !supported.has(key)))
    return unknown('The schema uses unsupported constraints.');
  if (rule.nullable === true && value === null && !rule.enum) return valid;
  if (Object.keys(rule).length && !['type','properties','required','items','enum','minimum','maximum','minLength','maxLength'].some(key => Object.hasOwn(rule,key)))
    return unknown('No applicable constraints were found.');
  if (rule.required !== undefined && !Array.isArray(rule.required) ||
      rule.properties !== undefined && !object(rule.properties) ||
      rule.enum !== undefined && !Array.isArray(rule.enum))
    return unknown('Malformed schema constraints.');
  const type = rule.type;
  if (type !== undefined) {
    if (typeof type !== 'string' || !['string','object','integer','number','boolean','array','null'].includes(String(type)))
      return unknown('Unsupported schema type.');
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (type !== actual && !(type === 'integer' && Number.isInteger(value)))
      return invalid('A request field has the wrong type.');
  }
  if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))))
    return unknown('Numeric precision is uncertain.');
  if (Array.isArray(rule.enum)) {
    if (rule.enum.some(v => v !== null && typeof v === 'object')) return unknown('Unsupported complex enum.');
    if (!rule.enum.includes(value)) return invalid('A request value is outside the permitted enumeration.');
  }
  if (typeof value === 'number' && (typeof rule.minimum === 'number' && value < rule.minimum ||
      typeof rule.maximum === 'number' && value > rule.maximum)) return invalid('Numeric constraint violated.');
  if (typeof value === 'string') {
    const length = Array.from(value).length;
    if (typeof rule.minLength === 'number' && length < rule.minLength ||
        typeof rule.maxLength === 'number' && length > rule.maxLength) return invalid('String length constraint violated.');
  }
  let result = valid;
  if (object(value)) {
    const props = object(rule.properties) ? rule.properties : {};
    if (Array.isArray(rule.required)) for (const key of rule.required) {
      if (typeof key !== 'string') return unknown('Invalid required property declaration.');
      if (Object.hasOwn(value,key)) continue;
      if (Object.hasOwn(props,key)) {
        const child = resolve(root,props[key]);
        if (!child) return unknown('Unresolved required property.');
        if (child.readOnly === true) continue;
      }
      return invalid('A required request property is missing.');
    }
    for (const [key,child] of Object.entries(props)) {
      if (!Object.hasOwn(value,key)) continue;
      const check = validate(root,child,value[key],depth+1);
      if (check.status === 'INVALID') return check;
      if (check.status !== 'VALID') result = check;
    }
  }
  if (Array.isArray(value) && rule.items !== undefined) for (const item of value) {
    const check = validate(root,rule.items,item,depth+1);
    if (check.status === 'INVALID') return check;
    if (check.status !== 'VALID') result = check;
  }
  return result;
}

function mediaType(value: unknown) {
  return typeof value === 'string' ? value.split(';')[0]?.trim().toLowerCase() : undefined;
}

export function checkRequest(event: Evidence, spec: Row, version: string) {
  const data = event.data;
  const method = data.request_method ?? data.http_method;
  const uri = data.uri_path;
  if (!object(spec.info) || String(spec.info.version ?? '') !== version)
    return unknown('The API document version is unconfirmed.');
  if (!object(spec.paths) || typeof method !== 'string' || typeof uri !== 'string')
    return unknown('Request method or path is missing.');
  const verb = method.toLowerCase();
  if (!/^(get|post|put|patch|delete|options|head|trace)$/.test(verb)) return unknown('Unknown HTTP method.');
  const rawPath = uri.split(/[?#]/)[0]!;
  const base = typeof spec.basePath === 'string' ? spec.basePath.replace(/\/$/,'') : '';
  const path = base && rawPath.startsWith(base+'/') ? rawPath.slice(base.length) : rawPath;
  const segments = path.split('/');
  const candidates = Object.hasOwn(spec.paths,path) ? [path] : Object.keys(spec.paths).filter(pattern => {
    const parts = pattern.split('/');
    return parts.length === segments.length && parts.every((part,i) =>
      part === segments[i] || (segments[i] && /^\{[^{}]+\}$/.test(part)));
  });
  if (candidates.length !== 1) return unknown('No unique API path matches the request.');
  const pattern = candidates[0]!;
  const item = resolve(spec,spec.paths[pattern]);
  const op = item?.[verb];
  if (!item || !object(op)) return unknown('Operation is unavailable.');
  const parameters = [item.parameters,op.parameters].flatMap(p => Array.isArray(p) ? p : []).map(p => resolve(spec,p));
  const consumes = op.consumes ?? spec.consumes;
  const operation = {path:pattern,method:verb,parameters,requestBody:resolve(spec,op.requestBody),
    responses:op.responses,consumes,produces:op.produces ?? spec.produces};
  const finish = (check: Check) => ({...check,operation});
  const headers = object(data.request_http_headers) ? data.request_http_headers : undefined;
  const header = headers && Object.entries(headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1];
  const media = mediaType(data.request_content_type ?? data.content_type ?? header);
  let schema: unknown;
  if (spec.swagger === '2.0') {
    if (parameters.some(p => !p)) return finish(unknown('Unresolved operation parameter.'));
    const bodies = parameters.filter(p => p?.in === 'body');
    if (bodies.length > 1) return finish(unknown('Ambiguous request schema.'));
    if (!bodies.length) return finish({status:'NOT_APPLICABLE',reason:'No JSON request body is defined.'});
    if (!media || !Array.isArray(consumes) || !consumes.includes(media))
      return finish(unknown('Request media type is unconfirmed.'));
    schema = bodies[0]?.schema;
  } else {
    if (op.requestBody === undefined) return finish({status:'NOT_APPLICABLE',reason:'No request body is defined.'});
    const content = operation.requestBody?.content;
    const selected = media && object(content) ? content[media] : undefined;
    if (!object(selected)) return finish(unknown('Request media type or schema is unconfirmed.'));
    schema = selected.schema;
  }
  if (!media?.endsWith('/json') && !media?.endsWith('+json')) return finish(unknown('Unsupported request format.'));
  if (!Object.hasOwn(data,'request_body')) return finish(unknown('Request body was not observed.'));
  let value = data.request_body;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); }
    catch { return finish(unknown('Request body could not be parsed as JSON.')); }
  }
  return {...finish(validate(spec,schema,value)),schema:resolve(spec,schema)};
}
