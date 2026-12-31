import { AsyncLocalStorage } from 'node:async_hooks';
import type { Config } from '../config.js';

export interface Context {
  request_id: string;
  start: number;
  transaction_id?: string;
}

export const context = new AsyncLocalStorage<Context>();

// Keep diagnostics separate from source objects. Never serialize a request or
// response object, which can carry raw bodies, cookies and authentication.
function diagnostic(error: unknown, depth = 0): unknown {
  if (!(error instanceof Error)) return { name: 'UnknownError' };
  return {
    name: error.name, message: error.message, stack: error.stack,
    cause: depth < 3 && error.cause ? diagnostic(error.cause, depth + 1) : undefined
  };
}

export function createLogger(config: Config, write: (line: string) => void = console.log) {
  function clean(value: string) {
    if (config.LLM_API_KEY) value = value.replaceAll(config.LLM_API_KEY, '[REDACTED]');
    return value.replaceAll(config.SERVER_API_KEY, '[REDACTED]')
      .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1')
      .replace(/\b(?:Bearer|Basic|Splunk)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '[REDACTED]')
      .replace(/((?:authorization|cookie|password|secret|token|api[-_]?key|client[-_]?secret)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\r\n&]*)/gi, '$1[REDACTED]');
  }

  return function log(event: string, message: string, fields: Record<string, unknown> = {},
                      level: 'INFO' | 'WARN' | 'ERROR' = 'INFO', ctx = context.getStore()) {
    const timestamp = new Date().toISOString();
    const component = event.split('.')[0];
    const record = {
      timestamp, level, event, message, component, operation: event, source: 'support-bot',
      request_id: ctx?.request_id, transaction_id: ctx?.transaction_id, ...fields
    };
    const json = JSON.stringify(record, (key, value) => {
      if (/^(?:authorization|proxy-authorization|(?:set-)?cookie|password|secret|(?:access[-_]?|refresh[-_]?|id[-_]?)?token|api[-_]?key|client[-_]?secret)$/i.test(key)) return '[REDACTED]';
      if (value instanceof Error) return diagnostic(value);
      return typeof value === 'string' ? clean(value) : value;
    });
    if (config.LOG_FORMAT === 'json') return write(json);
    const {timestamp: time, level: severity, event: name, ...details} = JSON.parse(json);
    write([time, severity, name, JSON.stringify(details)].join(' '));
  };
}
export type Logger = ReturnType<typeof createLogger>;
