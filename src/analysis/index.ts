import type { createAcquisition } from '../acquisition/index.js';
import type { Evidence } from '../acquisition/events.js';
import { checkRequest } from './contract.js';

type Acquisition = Awaited<ReturnType<ReturnType<typeof createAcquisition>>>;
const correlationFields = ['global_transaction_id','common_transaction_id','ace_transaction_id',
  'commonData.transactionId','commonData.globalTransactionId','common-transaction-id','x-global-transaction-id'];

function stage(event: Evidence) {
  const {data} = event;
  if (event.id.startsWith('A')) return 'API Connect';
  for (const label of [data.step,data.service,data.index]) {
    if (typeof label !== 'string') continue;
    if (/(^|[-_. ])apic($|[-_. ])/i.test(label)) return 'API Connect';
    if (/(^|[-_. ])ace($|[-_. ])/i.test(label)) return 'ACE';
    if (/^(provider|backend)$/i.test(label)) return 'Backend';
  }
  return data.api_ref || data.api_name ? 'API Connect' : 'Unclassified';
}

function observation(event: Evidence) {
  const {data,status,id} = event;
  const code = typeof status === 'string' || typeof status === 'number'
    ? String(status).match(/^([1-5]\d\d)(?:\s|$)/)?.[1] : undefined;
  const failure = Number(code) >= 400 || data.is_error === 1 || data.is_error === '1' ||
    data.is_error === true || String(data.log_level).toUpperCase() === 'ERROR' ||
    !!data.error_message || !!data.error_code;
  const timestamp = data.datetime ?? data._time;
  const time = typeof timestamp === 'number' || (typeof timestamp === 'string' && /^\d+(\.\d+)?$/.test(timestamp))
    ? Number(timestamp)*1000 : typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  return {id,stage:stage(event),code,failure,time};
}

export async function analyzeTransaction(result: Acquisition) {
  const gaps = new Set(result.warnings);
  const chain = result.events.map(observation);
  if (chain.every(step => Number.isFinite(step.time))) chain.sort((a,b) => a.time-b.time);
  else gaps.add('Some timestamps are missing. Observation order is unconfirmed.');
  const stages = new Set(chain.map(step => step.stage));
  for (const stage of ['API Connect','ACE','Backend'])
    if (!stages.has(stage)) gaps.add(stage+' execution was not confirmed.');
  if (stages.has('Unclassified')) gaps.add('Some events could not be assigned to an execution stage.');
  const conflicts = correlationFields.filter(field => {
    const ids = result.events.map(e => e.data[field]).filter(v => typeof v === 'string' && v.length);
    return new Set(ids).size > 1;
  });
  if (conflicts.length) gaps.add('Conflicting correlation identifiers. A common transaction chain is uncertain.');
  if (result.events.length > 1 && !correlationFields.some(field =>
    result.events.every(e => typeof e.data[field] === 'string' && e.data[field] && e.data[field] === result.events[0]?.data[field])))
    gaps.add('No shared correlation identifier was observed across all steps.');

  const candidates = result.events.filter(e => stage(e) === 'API Connect' &&
    (e.data.request_method || e.data.http_method || e.data.uri_path || Object.hasOwn(e.data,'request_body')));
  const event = candidates[0];
  const contract = result.api.reason !== 'resolved' || !result.spec
    ? {status:'INSUFFICIENT_INFORMATION',reason:'No unique API identity and document were confirmed.'}
    : conflicts.length || candidates.length !== 1 || !event
      ? {status:'INSUFFICIENT_INFORMATION',reason:'A unique correlated request could not be established.'}
      : {...await checkRequest(event,result.spec,result.api.version),evidence:[event.id,'M1']};
  if (contract.status === 'INSUFFICIENT_INFORMATION') gaps.add(contract.reason);
  if ('partial' in contract && contract.partial) gaps.add('Some schema constraints could not be evaluated.');
  const failures = chain.filter(step => step.failure);
  const evidence = result.events.map(e => ({id:e.id,source:e.id.startsWith('S')?'splunk':'analytics'}));
  if (result.spec) evidence.push({id:'M1',source:'management'});
  return {chain,failures,contract,conflicts,evidence,warnings:[...gaps]};
}

// Render only controlled diagnostic text, evidence IDs and status codes.
// Original payloads and selected OpenAPI objects stay inside trusted analysis.
const fallbackReasons = {
  disabled:'LLM disabled.',
  timeout:'The LLM request timed out.',
  unavailable:'The LLM service could not be reached.',
  upstream_error:'The LLM service returned an error.',
  invalid_response:'The LLM service returned an invalid report.',
  response_too_large:'The LLM response exceeded the configured size limit.',
  request_too_large:'The prepared LLM request exceeded the configured size limit.',
  unsafe_content:'The evidence could not be safely sent to the LLM.',
  context_preparation_failed:'The LLM context could not be prepared.'
};

export type FallbackReason = keyof typeof fallbackReasons;

export function localReport(analysis: Awaited<ReturnType<typeof analyzeTransaction>>, reason:FallbackReason = 'disabled') {
  const {chain,failures,contract,evidence,warnings} = analysis;
  const observed = new Map<string,string[]>();
  for (const step of chain) {
    const label = step.stage + (step.code ? ' status '+step.code : '') + (step.failure ? ' (error)' : '');
    const ids = observed.get(label) ?? [];
    ids.push(step.id);
    observed.set(label,ids);
  }
  const summary = Array.from(observed,([label,ids]) => label+' — '+ids.length+' observation(s) ['+ids[0]+']');
  const refs = 'evidence' in contract ? ' ['+contract.evidence.join(', ')+']' : '';
  const assessment = failures.length
    ? 'Error signals were observed at '+[...new Set(failures.map(f => f.stage))].join(', ')+'.'
    : 'No explicit error signal was observed. Successful completion remains unconfirmed.';
  const report = [
    'Local analysis — degraded mode',
    fallbackReasons[reason]+' Generated by the local analyzer.',
    '', 'Observed steps (grouped)', ...summary,
    '', 'Request body validation', contract.status+' — '+contract.reason+refs,
    '', 'Assessment', assessment,
    ...(contract.status === 'INVALID' && failures.some(step => step.code === '400' && step.stage === 'API Connect')
      ? ['The request violation may explain the gateway rejection. Check its validation trace to confirm.'] : []), 'Root cause unverified. Confidence in a causal diagnosis is low.',
    '', 'Missing information', ...(warnings.length ? warnings : ['No additional gaps identified.']),
    '', 'Next steps', contract.status === 'INVALID'
      ? 'Compare the original request mapping against the selected API version.'
      : 'Check the correlated gateway and downstream traces for the reported time window.'
  ].join('\n');
  return {status:warnings.length?'partial':'complete',report_mode:'local_fallback',
    llm:{status:reason},report,evidence,warnings};
}
