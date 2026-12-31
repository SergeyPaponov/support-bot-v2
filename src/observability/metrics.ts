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

  render() {
    const prefix = 'support_bot_http_request_duration_seconds';
    return [
      '# TYPE support_bot_http_requests_total counter',
      ...Array.from(this.requests, ([labels, count]) => 'support_bot_http_requests_total{' + labels + '} ' + count),
      '# TYPE ' + prefix + ' summary',
      prefix + '_count ' + this.count,
      prefix + '_sum ' + this.seconds,
      ''
    ].join('\n');
  }
}
