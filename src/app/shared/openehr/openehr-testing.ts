import { OptTemplate } from './opt-model';
import { parseOpt } from './opt-parser';

const cache = new Map<string, Promise<OptTemplate>>();

/** Test helper: parse one of the templates shipped in assets/openehr/templates. */
export function loadTestTemplate(id: string): Promise<OptTemplate> {
  let t = cache.get(id);
  if (!t) {
    const file = `/assets/openehr/templates/${id}.opt`;
    const load = (url: string) => fetch(url).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`${url}: ${r.status}`))));
    t = load(file).catch(() => load(`/base/src${file}`)).then(parseOpt);
    cache.set(id, t);
  }
  return t;
}
