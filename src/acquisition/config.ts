import { z } from 'zod';
import { limits } from './transport.js';

const endpoint = z.string().url().refine(s => {
  const u = new URL(s);
  return u.protocol === 'https:' && !u.username && !u.password && !u.hash && !u.search;
});
const scope = z.string().regex(/^[\w-]+$/);
const required = z.string().min(1);
const client = (seconds: number, kb: number) =>
  limits.default({timeoutMs: seconds * 1000, bytes: kb * 1024, debugInsecure:false});
const schema = z.object({
  SPLUNK_EXPORT_URL: endpoint,
  SPLUNK_TOKEN: required,
  SPLUNK_INDICES: z.string().transform(s => s.split(',')).pipe(z.array(scope)),
  SPLUNK_FIELDS: z.string().default('transaction_id,global_transaction_id,commonData.transactionId,commonData.globalTransactionId,common-transaction-id,x-global-transaction-id')
    .transform(s => s.split(',')).pipe(z.array(z.string().regex(/^[\w.-]+$/))),
  DETAILS_MODE: z.enum(['error-details','full-details']).default('error-details'),
  APIC_PLATFORM_URL: endpoint.refine(s => new URL(s).pathname === '/'),
  APIC_ORG: scope, APIC_CATALOG: scope, APIC_ANALYTICS_SERVICE: scope,
  APIC_TRANSACTION_FIELD: z.enum(['transaction_id','global_transaction_id']).default('global_transaction_id'),
  APIC_TOKEN_USERNAME: required, APIC_TOKEN_PASSWORD: required, APIC_TOKEN_REALM: required,
  APIC_TOKEN_CLIENT_ID: required, APIC_TOKEN_CLIENT_SECRET: required,
  APIC_SPEC_URL_TEMPLATE: endpoint.refine(s => {
    const path = new URL(s).pathname;
    return path.includes('%7Borg%7D') && (path.endsWith('/%7BapiId%7D/document') && path.includes('%7Bcatalog%7D') ||
      path.includes('%7Bdraft-api-name%7D') && path.includes('%7Bdraft-api-version%7D'));
  }),
  ACQUISITION_BYTES: z.coerce.number().int().positive().max(256*1024*1024).default(32*1024*1024),
  ACQUISITION_MS: z.coerce.number().int().positive().max(600000).default(120000),
  clients: z.object({
    token: client(15,64), splunk: client(60,16384), management: client(30,8192), analytics: client(30,8192)
  }).default({})
});
export type Settings = z.infer<typeof schema>;
export function settings(env: NodeJS.ProcessEnv, clients = {}) {
  function options(prefix: string) {
    const timeout = env[prefix + '_TIMEOUT_MS'];
    const bytes = env[prefix + '_MAX_RESPONSE_BYTES'];
    if (timeout === undefined && bytes === undefined) return undefined;
    return {timeoutMs: Number(timeout), bytes: Number(bytes)};
  }
  const parsed = schema.safeParse({...env, clients: {
    splunk: options('SPLUNK'), analytics: options('APIC_ANALYTICS'),
    management: options('APIC_MANAGEMENT'), token: options('APIC_TOKEN'), ...clients
  }});
  if (!parsed.success) throw new Error('Invalid acquisition configuration: ' +
    parsed.error.issues.map(i => i.path.join('.')).join(', '));
  return parsed.data;
}
