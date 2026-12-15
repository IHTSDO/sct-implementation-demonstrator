// Helpers to follow one item across two JSON documents (openEHR and FHIR).
// Ported from github.com/aHoejen/snomed-in-openehr (Anne Højen, Apache-2.0).

export type JsonValue = any;
export type JsonObject = Record<string, JsonValue>;

const escapeKey = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1');

/** Strip `_link` markers and record the JSON pointer of each marked node. */
export function extractLinks(value: JsonValue): { json: JsonValue; pointers: Map<string, string[]> } {
  const pointers = new Map<string, string[]>();
  const add = (id: string, ptr: string) => pointers.set(id, [...(pointers.get(id) ?? []), ptr]);
  const walk = (v: JsonValue, ptr: string): JsonValue => {
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${ptr}/${i}`));
    if (v && typeof v === 'object') {
      const out: JsonObject = {};
      for (const [k, x] of Object.entries(v)) {
        if (k === '_link') {
          for (const id of ([] as string[]).concat(x as string | string[])) add(id, ptr);
        } else {
          out[k] = walk(x, `${ptr}/${escapeKey(k)}`);
        }
      }
      return out;
    }
    return v;
  };
  return { json: walk(value, ''), pointers };
}

/** Resolve a JSON pointer ("" = whole document). */
export function resolvePointer(json: JsonValue, ptr: string): JsonValue {
  if (ptr === '') return json;
  let cur = json;
  for (const raw of ptr.split('/').slice(1)) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (cur == null || typeof cur !== 'object' || !(key in cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** Invert item id -> pointers into pointer -> item ids. */
export function invertPointers(linkPointers: Map<string, string[]>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, ptrs] of linkPointers) for (const p of ptrs) out.set(p, [...(out.get(p) ?? []), id]);
  return out;
}

/** One printed line of pretty JSON, with the items it belongs to (outermost first). */
export interface JsonLine {
  indent: string;
  key: string | null;
  text: string;
  kind: 'punct' | 'string' | 'number' | 'literal';
  tail: string;
  links: string[];
}

/** Pretty-print JSON as lines, tagging every line with the linked items that contain it. */
export function jsonLines(json: JsonValue, pointerToLinks: Map<string, string[]> = new Map()): JsonLine[] {
  const lines: JsonLine[] = [];
  const walk = (v: JsonValue, ptr: string, depth: number, key: string | null, last: boolean, inherited: string[]) => {
    const links = [...inherited, ...(pointerToLinks.get(ptr) ?? [])];
    const indent = '  '.repeat(depth);
    const tail = last ? '' : ',';
    if (v && typeof v === 'object') {
      const isArray = Array.isArray(v);
      const entries: [string, JsonValue][] = isArray ? v.map((x: JsonValue, i: number) => [String(i), x]) : Object.entries(v);
      const [open, close] = isArray ? ['[', ']'] : ['{', '}'];
      if (!entries.length) {
        lines.push({ indent, key, text: open + close, kind: 'punct', tail, links });
        return;
      }
      lines.push({ indent, key, text: open, kind: 'punct', tail: '', links });
      entries.forEach(([k, x], i) => walk(x, `${ptr}/${escapeKey(k)}`, depth + 1, isArray ? null : k, i === entries.length - 1, links));
      lines.push({ indent, key: null, text: close, kind: 'punct', tail, links });
      return;
    }
    const kind = typeof v === 'string' ? 'string' : typeof v === 'number' ? 'number' : 'literal';
    lines.push({ indent, key, text: JSON.stringify(v), kind, tail, links });
  };
  walk(json, '', 0, null, true, []);
  return lines;
}
