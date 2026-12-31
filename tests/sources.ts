import { randomUUID } from 'node:crypto';
export const env = {
  SPLUNK_EXPORT_URL:'https://search.invalid/export', SPLUNK_INDICES:'apic,ace', SPLUNK_TOKEN:randomUUID(),
  APIC_PLATFORM_URL:'https://api.invalid', APIC_ORG:'org', APIC_CATALOG:'catalog', APIC_ANALYTICS_SERVICE:'svc',
  APIC_TOKEN_USERNAME:'synthetic', APIC_TOKEN_PASSWORD:randomUUID(), APIC_TOKEN_CLIENT_ID:'test',
  APIC_TOKEN_CLIENT_SECRET:randomUUID(), APIC_TOKEN_REALM:'test',
  APIC_SPEC_URL_TEMPLATE:'https://api.invalid/{org}/{catalog}/apis/{apiId}/document'
};
