import type { Settings } from './config.js';

export type Row = Record<string, unknown>;
export const object = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

export function normalize(original: Row, id: string) {
  const event = object(original.event) ? original.event : original;
  const raw = event._raw;
  let format = 'unknown';
  let fields: Row = {};
  if (object(raw)) {
    fields = raw;
    format = 'json';
  } else if (typeof raw === 'string') {
    const text = raw.trim();
    if (/^[{\[]/.test(text)) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (object(parsed)) fields = parsed;
        format = 'json';
      } catch { format = 'malformed-json'; }
    } else if (text.startsWith('<')) {
      format = /<(?:[\w.-]+:)?Envelope\b/.test(text) ? 'soap' : 'xml';
      // Extract only simple technical tags. Never expand entities or execute input.
      for (const key of ['status_code','returnCode','error_code','faultcode']) {
        const match = text.match(new RegExp('<(?:[\\w.-]+:)?'+key+'>([^<]{1,128})</'));
        if (match) fields[key] = match[1];
      }
    } else format = 'text';
  }
  const data = {...fields,...event};
  return { id, original, format, data, status: data.status ?? data.status_code ?? data.returnCode };
}
export type Evidence = ReturnType<typeof normalize>;

export function search(c: Settings, transaction: string, start: string, end: string) {
  // Escape as a literal even for callers outside the REST adapter.
  const value = transaction.replace(/[\\"]/g,'\\$&');
  const indices = c.SPLUNK_INDICES.map(i => 'index="'+i+'"').join(' OR ');
  const fields = c.SPLUNK_FIELDS.map(f => f+'="'+value+'"').join(' OR ');
  const stages = ['search ('+indices+') ('+fields+')','spath',
    'eval provider=coalesce(provider,providerSystem), original_status=status',
    'eval status=coalesce(status,status_code,returnCode)',
    'eval is_error=if(is_error=1 OR match(status,"^[45][0-9][0-9]") OR match(status_code,"^[45][0-9][0-9]") OR match(returnCode,"^[45][0-9][0-9]") OR lower(log_level)="error" OR len(trim(error_code))>0 OR len(trim(error_message))>0,1,0)'];
  if (c.DETAILS_MODE === 'error-details') stages.push('eval _raw=if(is_error=1,_raw,null())');
  stages.push('sort 0 _time exact_time', 'eventstats count AS expected_count',
    'fields _time index _cd _bkt splunk_server caller service step status original_status exact_time global_transaction_id common_transaction_id ace_transaction_id log_level error_code error_message provider is_error status_code returnCode api_ref api_name api_version org_id org_name catalog_id catalog_name request_method http_method uri_path transaction_id latency_info duration_ms expected_count _raw '+c.SPLUNK_FIELDS.join(' '));
  return new URLSearchParams({search:stages.join(' | '), earliest_time:start, latest_time:end,
    output_mode:'json',preview:'false'}).toString();
}

export function identity(events: Evidence[], c: Settings) {
  const names = new Set<string>(), versions = new Set<string>();
  let conflict = false;
  for (const {data} of events) {
    const ref = data.api_ref;
    if (typeof ref === 'string') {
      const parts = ref.split(':');
      if (parts.length === 2) {
        names.add(parts[0]!);
        versions.add(parts[1]!);
      } else if (ref) conflict = true;
    }
    if (typeof data.api_name === 'string') names.add(data.api_name);
    if (typeof data.api_version === 'string') versions.add(data.api_version);
    for (const [key,expected] of [['org',c.APIC_ORG],['catalog',c.APIC_CATALOG]] as const) {
      const aliases = [data[key+'_name'],data[key+'_id']].filter(Boolean);
      if (aliases.length && !aliases.includes(expected)) conflict = true;
    }
  }
  const [name] = names, [version] = versions;
  if (conflict || names.size>1 || versions.size>1) return {reason:'ambiguous'} as const;
  if (!name || !version || !/^[\w][\w.-]*$/.test(name) || !/^[\w][\w.+-]*$/.test(version))
    return {reason:'missing'} as const;
  return {reason:'resolved', name, version} as const;
}
