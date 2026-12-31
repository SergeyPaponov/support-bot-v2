import { Failure, transport } from '../acquisition/transport.js';
import type { FallbackReason } from '../analysis/index.js';
import type { Config } from '../config.js';
import type { Logger } from '../observability/log.js';
import type { SafeLlmPayload } from './boundary.js';

export type VertexSend = (source:'vertex', url:URL, headers:Record<string,string>, body:string) => Promise<string>;

export function vertexClient(config:Config, log:Logger, mock?:VertexSend) {
  const {LLM_URL, LLM_API_KEY} = config;
  if (!LLM_URL || !LLM_API_KEY || config.LLM_DRY_RUN === 'true') return;
  const send = mock ?? transport({vertex:{
    timeoutMs:config.LLM_TIMEOUT_MS, bytes:config.LLM_MAX_RESPONSE_BYTES, debugInsecure:false
  }}, log);
  return async (body:SafeLlmPayload) => {
    const started = performance.now();
    log('llm.request.start','Requesting Vertex report',{bytes:Buffer.byteLength(body)});
    let outcome:FallbackReason | 'success' = 'unavailable';
    try {
      const raw = await send('vertex',new URL(LLM_URL),{
        Authorization:LLM_API_KEY, 'Content-Type':'application/json'
      },body);
      outcome = 'invalid_response';
      const envelope = JSON.parse(raw);
      if (envelope?.success !== true || typeof envelope.response !== 'string' || !envelope.response.trim())
        return {ok:false as const, reason:outcome};
      const report:string = envelope.response;
      outcome = 'success';
      return {ok:true as const, report};
    } catch (error) {
      if (outcome === 'success') outcome = 'unavailable';
      if (error instanceof Failure) {
        if (error.message === 'ABORT_ERR') outcome = 'timeout';
        if (error.message === 'Response byte limit') outcome = 'response_too_large';
        if (error.message.startsWith('Invalid response')) outcome = 'invalid_response';
        if (error.status && error.status >= 400) outcome = 'upstream_error';
      }
      return {ok:false as const, reason:outcome};
    } finally {
      if (outcome === 'invalid_response')
        log('llm.response.invalid','Vertex response failed validation',{},'WARN');
      log('llm.request.end','Vertex request finished',{outcome,duration_ms:performance.now()-started});
    }
  };
}
