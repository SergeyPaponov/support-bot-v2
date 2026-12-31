import { buildLlmContext } from '../llm/context.js';
import { preparePayload } from '../llm/boundary.js';
import { analyzeTransaction, localReport } from '../analysis/index.js';
import { createAcquisition } from '../acquisition/index.js';
import { settings, type Settings } from '../acquisition/config.js';
import { transport, type Send } from '../acquisition/transport.js';
import express, { type Response } from 'express';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Config } from '../config.js';
import { context, type Context, type Logger } from '../observability/log.js';
import { Metrics } from '../observability/metrics.js';

const input = z.object({ transaction_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/) }).strict();
const digest = (text: string) => createHash('sha256').update(text).digest();
const routes = new Set(['/healthz', '/readyz', '/metrics', '/api/analyze']);

function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ request_id: context.getStore()?.request_id, error: { code, message } });
}

export function createApp(config: Config, log: Logger, sources?: Settings, send?: Send) {
  const app = express();
  const metrics = new Metrics();
  const options = sources ?? (config.ACQUISITION_ENABLED === 'true' ? settings(process.env) : undefined);
  const acquire = options && createAcquisition(options, log, send ?? transport(options.clients, log, false,
    (source, ms, failed) => metrics.observeSource(source, ms, failed)));
  const expected = digest('Bearer ' + config.SERVER_API_KEY);
  let ready = false;
  app.disable('x-powered-by');
  app.enable('case sensitive routing');
  app.enable('strict routing');

  app.use((req, res, next) => {
    const ctx: Context = { request_id: randomUUID(), start: performance.now() };
    const route = routes.has(req.path) ? req.path : 'unknown';
    const http = { method: req.method, url: route };
    res.set('X-Request-ID', ctx.request_id).set('Cache-Control', 'no-store');
    context.run(ctx, () => {
      log('http.request', 'Request received', http);
      res.once('close', () => {
        const duration_ms = performance.now() - ctx.start;
        const status = res.writableFinished ? res.statusCode : 499;
        metrics.observe(route, status, duration_ms);
        log('http.response', 'Request finished', { ...http, status, duration_ms },
          status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'INFO', ctx);
      });
      next();
    });
  });

  app.get('/healthz', (_, res) => res.json({ status: 'ok' }));
  app.get('/readyz', (_, res) => res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unready' }));
  app.use((req, res, next) => {
    if (!timingSafeEqual(expected, digest(req.get('authorization') ?? ''))) {
      log('security.auth.failed', 'Bearer authentication failed', { status: 401 }, 'WARN');
      res.set('WWW-Authenticate', 'Bearer');
      return fail(res, 401, 'UNAUTHORIZED', 'Valid bearer authentication is required.');
    }
    next();
  });
  app.get('/metrics', (_, res) => res.type('text/plain; version=0.0.4').send(metrics.render()));

  app.post('/api/analyze', (req, res, next) => {
    if (!req.is('application/json')) return fail(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected application/json.');
    next();
  }, express.json({ limit: '32kb', inflate: false }), async (req, res) => {
    const parsed = input.safeParse(req.body);
    if (!parsed.success) {
      log('validation.error', 'Invalid transaction request', { status: 400 }, 'WARN');
      return fail(res, 400, 'INVALID_INPUT', 'Expected only transaction_id with 1-128 letters, digits or _ . : -');
    }
    const ctx = context.getStore()!;
    ctx.transaction_id = parsed.data.transaction_id;
    log('validation.success', 'Request validated',
      config.LOG_BODY_MODE === 'validated' ? { body: parsed.data } : {});
    if (acquire) {
      const result = await acquire(parsed.data.transaction_id);
      log('acquisition.end', 'Acquisition finished', {
        outcome: result.outcome, coverage: result.coverage, duration_ms: performance.now() - ctx.start
      });
      if (result.outcome === 'not_found')
        return fail(res, 404, 'TRANSACTION_NOT_FOUND', 'No transaction evidence was found.');
      if (result.outcome === 'unavailable')
        return fail(res, 502, 'ACQUISITION_FAILED', 'The transaction search could not be completed.');
      const started = performance.now();
      log('analysis.start', 'Analyzing local evidence');
      const analysis = analyzeTransaction(result);
      log('analysis.chain', 'Evaluated observations', {
        observations: analysis.chain.length, failures: analysis.failures.length,
        conflicts: analysis.conflicts, gaps: analysis.warnings.length
      });
      log('contract.result', 'Checked request body', {
        status: analysis.contract.status, reason: analysis.contract.reason
      });
      const response = localReport(analysis);
      if (config.LLM_DRY_RUN === 'true' && options) {
        // Synthetic WP4 exercise only. No outbound client or request is created.
        try {
          const llmContext = buildLlmContext(result, analysis);
          log('llm.context.prepared', 'Built local context', {count: llmContext.observations.length});
          preparePayload(llmContext, config.LLM_MAX_REQUEST_BYTES, log, [
            config.SERVER_API_KEY, options.SPLUNK_TOKEN, options.APIC_TOKEN_PASSWORD, options.APIC_TOKEN_CLIENT_SECRET
          ]);
        } catch {
          log('llm.context.error', 'Local report retained', {reason:'context_preparation_failed'}, 'WARN');
        }
      }
      log('analysis.end', 'Local report generated', {
        duration_ms: performance.now() - started, outcome: response.status, mode: response.report_mode,
        fallback_reason: response.llm.status
      });
      res.json({request_id: ctx.request_id, transaction_id: ctx.transaction_id, ...response});
      return;
    }
    fail(res, 501, 'ANALYSIS_NOT_IMPLEMENTED', 'Transaction acquisition is disabled.');
  });

  app.use((_, res) => fail(res, 404, 'ROUTE_NOT_FOUND', 'Route not found.'));
  app.use((error: unknown, _req: express.Request, res: Response, _next: express.NextFunction) => {
    const status = (error as { status?: number })?.status;
    // Parser errors include the unvalidated body, even in their messages.
    if (status === 400 || status === 413 || status === 415) {
      log('validation.error', 'JSON body rejected', { status }, 'WARN');
      if (status === 413) return fail(res, status, 'BODY_TOO_LARGE', 'Request exceeds 32 KiB.');
      if (status === 415) return fail(res, status, 'UNSUPPORTED_ENCODING', 'Unsupported JSON encoding.');
      return fail(res, status, 'INVALID_JSON', 'Expected a valid JSON object.');
    }
    log('http.error', 'Request processing failed', { error, status: 500 }, 'ERROR');
    fail(res, 500, 'INTERNAL_ERROR', 'Internal processing failure.');
  });

  return { app, setReady(value: boolean) {
    ready = value;
    log(value ? 'service.ready' : 'service.unready', 'Readiness changed', { ready });
  }};
}
