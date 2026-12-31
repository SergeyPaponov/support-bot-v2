import { z } from 'zod';
import type { Logger } from '../observability/log.js';
import type { Settings } from './config.js';
import { Failure, type Send } from './transport.js';

const response = z.object({access_token:z.string().min(1), expires_in:z.coerce.number().positive().optional()});

// Shared by both clients. Compare cache entries by identity so a late 401
// cannot invalidate a newer grant even if the token string is unchanged.
export function apicClient(c: Settings, send: Send, log: Logger, now = Date.now) {
  async function refresh() {
    const start = now();
    log('token.refresh.start','Requesting APIC grant');
    try {
      const raw = await send('token',new URL('/api/token',c.APIC_PLATFORM_URL),
        {'content-type':'application/json'}, JSON.stringify({
          username:c.APIC_TOKEN_USERNAME, password:c.APIC_TOKEN_PASSWORD, realm:c.APIC_TOKEN_REALM,
          client_id:c.APIC_TOKEN_CLIENT_ID, client_secret:c.APIC_TOKEN_CLIENT_SECRET, grant_type:'password'
        }));
      const {access_token,expires_in=28800} = response.parse(JSON.parse(raw));
      const refreshAt = start + 1000 * (expires_in - Math.min(300,expires_in/2));
      log('token.refresh.end','APIC grant received',{expires_in,duration_ms:now()-start});
      return {value:access_token, refreshAt};
    } catch {
      log('token.refresh.error','APIC authentication failed',{duration_ms:now()-start},'ERROR');
      throw new Failure('APIC authentication failed');
    }
  }
  let pending: ReturnType<typeof refresh> | undefined;
  let cached: Awaited<ReturnType<typeof refresh>> | undefined;
  function grant() {
    if (cached && now() < cached.refreshAt) {
      log('token.cache.hit','Using cached grant');
      return cached;
    }
    log('token.cache.miss','Grant required');
    return pending ??= refresh().then(entry => cached = entry).finally(() => { pending = undefined; });
  }
  return async (source: 'analytics'|'management', url: URL) => {
    const origin = source === 'analytics' ? c.APIC_PLATFORM_URL : c.APIC_SPEC_URL_TEMPLATE;
    if (url.origin !== new URL(origin).origin) throw new Failure('Unexpected APIC origin');
    for (let attempt=0;;attempt++) {
      const entry = await grant();
      try {
        return await send(source,url,{authorization:'Bearer '+entry.value});
      } catch (err) {
        if (!(err instanceof Failure && err.status === 401)) throw err;
        if (cached === entry) cached = undefined;
        if (attempt) throw err;
        log('token.retry','Retrying after HTTP 401',{source});
      }
    }
  };
}
