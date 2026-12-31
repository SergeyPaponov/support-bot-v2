import { parseDocument } from 'yaml';
import type { Settings } from './config.js';
import { object } from './events.js';
import { Failure } from './transport.js';

export async function specification(c: Settings, name: string, version: string,
                                    get: (url: URL) => Promise<string>) {
  const template = c.APIC_SPEC_URL_TEMPLATE.replaceAll('{org}',c.APIC_ORG).replaceAll('{catalog}',c.APIC_CATALOG);
  let url: URL;
  if (template.includes('{draft-api-name}')) {
    url = new URL(template.replaceAll('{draft-api-name}',name).replaceAll('{draft-api-version}',encodeURIComponent(version)));
  } else {
    const list = template.replace(/\/\{apiId\}\/document$/, '/'+name);
    if (list === template) throw new Failure('Unsupported Management template');
    let offset = 0, total, selected: string | undefined;
    const seen = new Set<string>();
    do {
      const page = new URL(list);
      page.searchParams.set('limit','100');
      page.searchParams.set('offset',String(offset));
      const result = JSON.parse(await get(page));
      if (!Array.isArray(result?.results) || !Number.isSafeInteger(result.total_results) ||
          (total !== undefined && total !== result.total_results) || !result.results.length)
        throw new Failure('Incomplete API list');
      total = result.total_results;
      for (const api of result.results) {
        if (api?.name !== name || typeof api.id !== 'string' || !/^[\w-]+$/.test(api.id) || seen.has(api.id))
          throw new Failure('Inconsistent API list');
        seen.add(api.id);
        if (api.version === version) {
          if (selected) throw new Failure('Ambiguous API version');
          selected = api.id;
        }
      }
      offset += result.results.length;
    } while (offset < total);
    if (!selected || offset !== total) throw new Failure('Unresolved API version');
    url = new URL(template.replaceAll('{apiId}', selected));
  }
  const text = await get(url);
  const doc = parseDocument(text,{uniqueKeys:true});
  if (doc.errors.length) throw new Failure('Malformed API document');
  const spec: unknown = doc.toJS({maxAliasCount:50});
  if (!object(spec) || !object(spec.paths) ||
      !(spec.swagger === '2.0' || /^3\.[01]\.\d+$/.test(String(spec.openapi))) ||
      (object(spec.info) && spec.info.version !== undefined && String(spec.info.version) !== version))
    throw new Failure('Unexpected API document or version');
  return spec;
}
