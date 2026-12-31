import { Agent, request } from 'node:https';
import { z } from 'zod';
import type { Logger } from '../observability/log.js';

export type Source = 'splunk' | 'token' | 'analytics' | 'management';
export const limits = z.object({
  timeoutMs: z.number().int().positive().max(300000),
  bytes: z.number().int().positive().max(128 * 1024 * 1024),
  debugInsecure: z.boolean().default(false)
});
export type Limits = z.infer<typeof limits>;
export type Send = (source: Source, url: URL, headers: Record<string,string>, body?: string) => Promise<string>;

export class Failure extends Error {
  constructor(message: string, readonly status?: number, readonly partial = '') {
    super(message);
  }
}

export function transport(settings: Record<Source, Limits>, log: Logger,
                          synthetic = false, observe?: (source: Source, ms: number, failed: boolean) => void): Send {
  for (const option of Object.values(settings)) {
    if (option.debugInsecure && (!synthetic || process.env.NODE_ENV !== 'test'))
      throw new Error('Insecure TLS requires an isolated synthetic test');
  }
  return async (source, url, headers, body) => {
    const { timeoutMs, bytes, debugInsecure } = settings[source];
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' || url.username || url.password || (debugInsecure && !local))
      throw new Error('Unsafe transport destination');
    const start = performance.now();
    const method = body === undefined ? 'GET' : 'POST';
    const info = {source, method, url: url.origin + url.pathname};
    log('http.request', 'Sending request', info);
    const agent = new Agent({rejectUnauthorized: !debugInsecure, proxyEnv: local ? undefined : process.env});
    let failed = true;
    let status: number | undefined;
    const chunks: Buffer[] = [];
    const partial = () => source === 'splunk' ? Buffer.concat(chunks).toString() : '';
    try {
      const result = await new Promise<string>((resolve, reject) => {
        const req = request(url, { method, headers, agent, signal: AbortSignal.timeout(timeoutMs) }, res => {
          status = res.statusCode;
          res.on('error', reject);
          if (!status || status < 200 || status >= 300) {
            reject(new Failure('Upstream HTTP ' + status, status));
            res.destroy();
            return;
          }
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            if (size + chunk.length > bytes) {
              chunks.push(chunk.subarray(0, bytes - size));
              reject(new Failure('Response byte limit', status, partial()));
              res.destroy();
              return;
            }
            size += chunk.length;
            chunks.push(chunk);
          });
          res.on('end', () => resolve(Buffer.concat(chunks).toString()));
        });
        req.on('error', reject);
        req.end(body);
      });
      failed = false;
      return result;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const failure = err instanceof Failure ? err : new Failure(code || 'Transport error', status, partial());
      log('http.error', 'Upstream request failed', {...info, status, reason: failure.message}, 'ERROR');
      throw failure;
    } finally {
      agent.destroy();
      const duration_ms = performance.now() - start;
      observe?.(source, duration_ms, failed);
      log('http.response', 'Upstream request finished', {...info, status, duration_ms, failed});
    }
  };
}
