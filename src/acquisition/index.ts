import type { Logger } from '../observability/log.js';
import { apicClient } from './auth.js';
import type { Settings } from './config.js';
import { identity, normalize, object, search, type Evidence, type Row } from './events.js';
import { specification } from './management.js';
import { Failure, transport, type Send } from './transport.js';

type Coverage = 'complete'|'incomplete'|'unavailable'|'skipped';
export function createAcquisition(c: Settings, log: Logger, send: Send = transport(c.clients, log)) {
  const apic = apicClient(c, send, log);
  return async function acquire(transaction: string) {
    const now = Date.now();
    const end = new Date(now).toISOString(), start = new Date(now - 14*86400000).toISOString();
    const deadline = performance.now() + c.ACQUISITION_MS;
    let remaining = c.ACQUISITION_BYTES;
    const events: Evidence[] = [];
    const warnings = new Set<string>();
    const coverage: Record<'splunk'|'analytics'|'management',Coverage> =
      {splunk:'unavailable',analytics:'skipped',management:'skipped'};
    function warn(reason: string) {
      warnings.add(reason);
      log('acquisition.warning','Acquisition gap',{reason},'WARN');
    }
    async function read(source:'analytics'|'management',url:URL) {
      if (performance.now() >= deadline || remaining <= 0) throw new Failure('Acquisition budget exhausted');
      const text = await apic(source,url);
      if (performance.now() >= deadline) throw new Failure('Acquisition deadline exceeded');
      remaining -= Buffer.byteLength(text);
      if (remaining < 0) throw new Failure('Acquisition byte limit');
      return text;
    }

    log('splunk.search.start','Searching transaction chain',{start,end,mode:c.DETAILS_MODE});
    let raw = '', incomplete = false;
    try {
      raw = await send('splunk',new URL(c.SPLUNK_EXPORT_URL),{
        authorization:'Splunk '+c.SPLUNK_TOKEN,'content-type':'application/x-www-form-urlencoded'
      },search(c,transaction,start,end));
      coverage.splunk = 'complete';
    } catch (error) {
      if (error instanceof Failure) raw = error.partial.slice(0,error.partial.lastIndexOf('\n')+1);
      incomplete = true;
      warn('Splunk request failed or was interrupted');
    }
    let expected: number | undefined;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      remaining -= Buffer.byteLength(line)+1;
      if (remaining < 0 || performance.now() >= deadline) {
        incomplete = true;
        warn('Acquisition budget exhausted');
        break;
      }
      try {
        const row = JSON.parse(line);
        if (row?.preview === true) continue;
        if (!object(row?.result) || row.error || row.messages?.length) incomplete = true;
        if (!object(row?.result)) continue;
        const count = Number(row.result.expected_count);
        if (Number.isSafeInteger(count)) {
          if (expected !== undefined && expected !== count) incomplete = true;
          expected = count;
        }
        events.push(normalize(row.result,'S'+(events.length+1)));
      } catch { incomplete = true; }
    }
    if (expected !== undefined && expected !== events.length) incomplete = true;
    if (incomplete) {
      coverage.splunk = events.length ? 'incomplete' : 'unavailable';
      warn('Splunk results '+coverage.splunk);
    }
    log('splunk.search.end','Splunk search finished',{count:events.length,outcome:coverage.splunk});
    const first = identity(events,c);
    const reason = first.reason !== 'resolved' ? first.reason :
      incomplete || !events.some(e => e.status != null) ? 'missing diagnostics' : undefined;
    if (reason) {
      log('analytics.used','Requesting additional evidence',{reason});
      let offset = 0, accepted = 0, total: number | undefined;
      const seen = new Set<string>();
      const url = new URL('/analytics/'+c.APIC_ANALYTICS_SERVICE+'/catalogs/'+c.APIC_ORG+'/'+c.APIC_CATALOG+'/events',c.APIC_PLATFORM_URL);
      url.search = new URLSearchParams({[c.APIC_TRANSACTION_FIELD]:'equals:'+transaction,start,end,limit:'100'}).toString();
      try {
        coverage.analytics = 'complete';
        while (true) {
          url.searchParams.set('offset',String(offset));
          log('analytics.page','Fetching Analytics page',{offset});
          const page = JSON.parse(await read('analytics',url));
          if (!Array.isArray(page?.events) || !Number.isSafeInteger(page.total) || page.total < 0 ||
              (page.offset !== undefined && page.offset !== offset)) throw new Failure('Invalid Analytics page');
          if (total !== undefined && total !== page.total) coverage.analytics = 'incomplete';
          total = page.total as number;

          for (const row of page.events) {
            const data = object(row?.event) ? row.event : row;
            const time = Date.parse(data?.datetime);
            if (data?.[c.APIC_TRANSACTION_FIELD] !== transaction || !Number.isFinite(time) ||
                time > now || time < now-14*86400000 || (row.id && seen.has(row.id))) {
              coverage.analytics = 'incomplete';
              continue;
            }
            if (row.id) seen.add(row.id);
            events.push(normalize(row,'A'+(++accepted)));

          }
          offset += page.events.length;
          if (offset >= total || !page.events.length ) {
            if (offset !== total) coverage.analytics = 'incomplete';
            break;
          }
        }
      } catch { coverage.analytics = accepted ? 'incomplete' : 'unavailable'; }
      if (coverage.analytics !== 'complete') warn('Analytics results '+coverage.analytics);
      log('analytics.end','Analytics search finished',{count:accepted,outcome:coverage.analytics});
    } else log('analytics.skipped','Splunk identity and diagnostics sufficient');

    const api = identity(events,c);
    if (events.some(e => e.format === 'malformed-json')) warn('Malformed event retained as original evidence');
    log('api.identity.resolve','API identity evaluated',{outcome:api.reason});
    let spec: Row | undefined;
    if (api.reason === 'resolved') {
      log('management.swagger.start','Retrieving API document');
      try {
        spec = await specification(c,api.name,api.version,url => read('management',url));
        coverage.management = 'complete';
      } catch (error) {
        coverage.management = 'unavailable';
        warn(error instanceof Failure ? error.message : 'Invalid Management response');
      }
      log('management.swagger.end','Document retrieval finished',{outcome:coverage.management});
    } else if (events.length) warn('API identity '+api.reason);
    const outcome = events.length ? 'found' :
      coverage.splunk === 'complete' && coverage.analytics === 'complete' ? 'not_found' : 'unavailable';
    return {outcome,events,api,spec,coverage,warnings:[...warnings],start,end};
  };
}
