import { OptCodeSet, OptNode, OptTemplate } from './opt-model';
import { suggestedValueSet } from './term-binding-catalog';
import { eclForCodeSet } from './value-sets';

/**
 * The ways an openEHR template can say which answers an item accepts, from most to least specific:
 *
 * - local:     a list of local at-codes defined by the archetype (optionally bound to SNOMED CT)
 * - list:      a fixed list of codes from an external terminology, written into the template
 * - reference: an external value set, referenced by URI or ac-code (often with ECL behind it)
 * - any:       any code from a named terminology
 * - suggested: free text today, where a SNOMED CT value set is suggested by this demonstrator
 */
export type ValueSetPattern = 'local' | 'list' | 'reference' | 'any' | 'suggested';
export const VALUE_SET_PATTERNS: ValueSetPattern[] = ['local', 'list', 'reference', 'any', 'suggested'];

export interface ValueSetRow {
  node: OptNode;
  pattern: ValueSetPattern;
  codeSet: OptCodeSet | null;
  /** SNOMED CT ECL that expands the value set, when it can be expressed. */
  ecl: string | null;
  /** URI or FHIR ValueSet URL of an external reference. */
  uri: string | null;
  terminology: string | null;
  /** The item also accepts plain text (DV_CODED_TEXT or DV_TEXT). */
  alsoText: boolean;
  noteKey?: string;
}

const PATTERN: Record<OptCodeSet['kind'], ValueSetPattern> = { local: 'local', 'external-list': 'list', external: 'reference', 'external-any': 'any' };

/** Every coded item of a template, and every free-text item with a suggested value set. */
export function valueSetRows(template: OptTemplate): ValueSetRow[] {
  const rows: ValueSetRow[] = [];
  for (const node of template.nodes) {
    if (node.kind !== 'element' || node.removed) continue;
    const coded = node.values.find((v) => v.codeSet);
    const alsoText = node.values.some((v) => v.rmType === 'DV_TEXT');
    if (coded?.codeSet) {
      const cs = coded.codeSet;
      rows.push({
        node, pattern: PATTERN[cs.kind], codeSet: cs, alsoText,
        ecl: eclForCodeSet(cs),
        uri: cs.reference?.valueSetUrl ?? cs.reference?.uri ?? null,
        terminology: cs.terminology ?? cs.reference?.terminology ?? null,
      });
      continue;
    }
    const suggested = suggestedValueSet(node);
    if (suggested) rows.push({ node, pattern: 'suggested', codeSet: null, ecl: suggested.ecl, uri: null, terminology: 'SNOMED CT', alsoText: true, noteKey: suggested.noteKey });
  }
  return rows;
}

/** Free-text items with no value set: nothing to search, only words to store. */
export function plainTextItems(template: OptTemplate): OptNode[] {
  return template.nodes.filter(
    (n) => n.kind === 'element' && !n.removed && n.values.length > 0 && n.values.every((v) => v.rmType === 'DV_TEXT') && !suggestedValueSet(n),
  );
}

/** How one answer is stored in the openEHR data, as canonical JSON. */
export function storedExample(row: ValueSetRow): object {
  const code = row.codeSet?.codes[0];
  if (row.pattern === 'local' && code) {
    return { _type: 'DV_CODED_TEXT', value: code.text ?? code.code, defining_code: { terminology_id: { value: 'local' }, code_string: code.code } };
  }
  const terminology = row.pattern === 'any' || row.pattern === 'list' ? (row.terminology ?? 'SNOMED-CT') : 'SNOMED-CT';
  return {
    _type: 'DV_CODED_TEXT',
    value: code?.text ?? '…',
    defining_code: { terminology_id: { value: terminology.replace(/ /g, '-') }, code_string: code?.code ?? '…' },
  };
}
