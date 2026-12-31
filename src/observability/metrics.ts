export class Metrics {
  private readonly requests = new Map<string, number>();
  private seconds = 0;
  private count = 0;

  observe(route: string, status: number, durationMs: number) {
    const labels = 'route="' + route + '",status="' + status + '"';
    this.requests.set(labels, (this.requests.get(labels) ?? 0) + 1);
    this.seconds += durationMs / 1000;
    this.count++;
  }

  private readonly sources = new Map<string, {seconds:number, count:number, errors:number}>();

  observeSource(source: string, ms: number, failed: boolean) {
    const entry = this.sources.get(source) ?? {seconds:0, count:0, errors:0};
    entry.seconds += ms / 1000;
    entry.count++;
    if (failed) entry.errors++;
    this.sources.set(source, entry);
  }

  private readonly llm = new Map<string,number>();
  private fallbacks = 0;
  private rejected = 0;

  observeLlm(outcome:string, durationMs:number, rejected:boolean) {
    this.llm.set(outcome,(this.llm.get(outcome) ?? 0)+1);
    if (outcome !== 'success') this.fallbacks++;
    if (rejected) this.rejected++;
    if (outcome !== 'disabled' && !rejected && outcome !== 'context_preparation_failed')
      this.observeSource('vertex',durationMs,outcome !== 'success');
  }

  render() {
    const prefix = 'support_bot_http_request_duration_seconds';
    return [
      ...Array.from(this.llm, ([outcome,count]) => `support_bot_llm_outcomes_total{outcome="${outcome}"} ${count}`),
      'support_bot_llm_fallbacks_total ' + this.fallbacks,
      'support_bot_boundary_rejections_total ' + this.rejected,
      '# TYPE support_bot_http_requests_total counter',
      ...Array.from(this.requests, ([labels, count]) => 'support_bot_http_requests_total{' + labels + '} ' + count),
      '# TYPE ' + prefix + ' summary',
      prefix + '_count ' + this.count,
      prefix + '_sum ' + this.seconds,
      ...Array.from(this.sources, ([source, entry]) => [
        `support_bot_source_requests_total{source="${source}"} ${entry.count}`,
        `support_bot_source_errors_total{source="${source}"} ${entry.errors}`,
        `support_bot_source_duration_seconds_total{source="${source}"} ${entry.seconds}`
      ]).flat(),
      ''
    ].join('\n');
  }
}
