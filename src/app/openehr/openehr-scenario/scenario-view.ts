import { JsonValue, resolvePointer } from '../../shared/openehr/json-links';
import { OptTemplate } from '../../shared/openehr/opt-model';
import { archetypeRoots } from '../../shared/openehr/opt-display';
import { ScenarioItem } from '../scenarios/scenario.model';

export interface ItemGroup {
  key: string;
  archetypeId: string;
  rmType: string;
  name: string;
  items: ScenarioItem[];
  isRoot: boolean;
  /** Name of the archetype this one is nested in, unless that is the template's root. */
  inside: string | null;
}

/** Items grouped by the archetype they belong to, in template order once the template is loaded. */
export function groupItems(items: ScenarioItem[], template: OptTemplate | null): ItemGroup[] {
  if (!template) {
    return [...new Set(items.map((i) => i.openehr.archetype))].map((id) => ({
      key: id, archetypeId: id, rmType: id.split('-')[2]?.split('.')[0] ?? '', name: id.split('.')[1] ?? id,
      items: items.filter((i) => i.openehr.archetype === id), isRoot: false, inside: null,
    }));
  }
  const roots = archetypeRoots(template);
  const placed = new Set<ScenarioItem>();
  const groups: ItemGroup[] = [];
  roots.forEach(({ node, parent }, n) => {
    // An archetype can appear twice under different names; items name their copy with `instance`.
    const own = items.filter((i) => !placed.has(i) && i.openehr.archetype === node.archetypeId && (!i.openehr.instance || i.openehr.instance === node.name));
    if (!own.length) return;
    own.forEach((i) => placed.add(i));
    groups.push({
      key: node.id, archetypeId: node.archetypeId!, rmType: node.rmType, name: node.name, items: own, isRoot: n === 0,
      inside: parent && parent.id !== roots[0].node.id ? parent.name : null,
    });
  });
  return groups;
}

/** True when FHIR receives only words: a CodeableConcept with text and no coding, or a note. */
export function sentAsTextOnly(item: ScenarioItem, fhir: JsonValue, pointers: string[]): boolean {
  if (item.how !== 'text' || !pointers.length) return false;
  return pointers.every((p) => {
    const v = resolvePointer(fhir, p);
    return v && typeof v === 'object' && !Array.isArray(v) && !v.coding;
  });
}

/** Plain summary of what the message carries: "148 mmHg", "Sitting position", "high". */
export function fhirSummary(fhir: JsonValue, pointers: string[]): string {
  return [...new Set(pointers.map((p) => summarise(resolvePointer(fhir, p))).filter(Boolean))].join(' · ');
}

function summarise(v: JsonValue): string {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return v.map(summarise).filter(Boolean).join(', ');
  if ('value' in v && 'unit' in v) return `${v.value} ${v.unit}`;
  if (v.valueQuantity) return summarise(v.valueQuantity);
  if (v.valueCodeableConcept) return summarise(v.valueCodeableConcept);
  if (v.reference) return v.reference;
  if (v.coding) {
    const main = v.coding.find((c: JsonValue) => c.system === 'http://snomed.info/sct') ?? v.coding[0];
    return main?.display || main?.code || v.text || '';
  }
  if (v.text) return v.text;
  return v.manifestation ? summarise(v.manifestation) : '';
}

/**
 * The codings the message carries for an item, in message order: those of the CodeableConcept
 * it points at, or of that element's `code` or `valueCodeableConcept`. Nested resources are not searched.
 */
export function fhirCodings(fhir: JsonValue, pointers: string[]): { system: string; code: string; display?: string }[] {
  const out: { system: string; code: string; display?: string }[] = [];
  for (const p of pointers) {
    const v = resolvePointer(fhir, p);
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const concept = v.coding ? v : v.code?.coding ? v.code : v.valueCodeableConcept;
    for (const c of concept?.coding ?? []) {
      if (c?.code && !out.some((o) => o.system === c.system && o.code === c.code)) out.push(c);
    }
  }
  return out;
}

/** Display name of a FHIR coding system URI, as used in scenario terms. */
export function systemName(uri: string): string {
  if (/snomed\.info\/sct/.test(uri)) return 'SNOMED CT';
  if (/loinc\.org/.test(uri)) return 'LOINC';
  return uri;
}

/** Only the parts of the JSON an item maps to, with big containers shortened. */
export function snippets(json: JsonValue, pointers: string[]): JsonValue[] {
  return pointers.map((p) => {
    const value = resolvePointer(json, p);
    const key = p.split('/').pop() ?? '';
    const short = value && typeof value === 'object' ? trim(value) : value;
    return (value && typeof value === 'object' && (/^\d+$/.test(key) || !key)) ? short : { [key]: short };
  });
}

function trim(v: JsonValue, depth = 0): JsonValue {
  if (Array.isArray(v)) return depth > 3 ? ['…'] : v.map((x) => trim(x, depth + 1));
  if (!v || typeof v !== 'object') return v;
  if (depth > 0 && v._type && !/^(ELEMENT|DV_|CODE_PHRASE|TERMINOLOGY_ID|TERM_MAPPING|PARTY_SELF)/.test(v._type)) {
    return { _type: v._type, archetype_node_id: v.archetype_node_id, '…': '…' };
  }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x, depth + 1)]));
}
