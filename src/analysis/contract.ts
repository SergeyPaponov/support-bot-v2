import { validate } from './schema.js';
import { object, type Evidence, type Row } from '../acquisition/events.js';

type Status = 'VALID' | 'INVALID' | 'INSUFFICIENT_INFORMATION' | 'NOT_APPLICABLE';
type Check = { status: Status; reason: string };
const unknown = (reason: string): Check => ({status:'INSUFFICIENT_INFORMATION',reason});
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

function mediaType(value: unknown) {
  return typeof value === 'string' ? value.split(';')[0]?.trim().toLowerCase() : undefined;
}

export async function checkRequest(event: Evidence, spec: Row, version: string) {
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
  return {operation,...await validate(spec,schema,value),schema:resolve(spec,schema)};
}
