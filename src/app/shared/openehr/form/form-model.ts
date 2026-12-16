import { OptCode, OptDataValue, OptInterval, OptNode, OptTemplate, OptUnit } from '../opt-model';
import { suggestedValueSet } from '../term-binding-catalog';
import { eclForCodeSet } from '../value-sets';

/** Data types the renderer can capture. */
export type FieldType = 'coded-search' | 'coded-list' | 'ordinal' | 'quantity' | 'proportion' | 'count' | 'text' | 'boolean' | 'datetime' | 'date' | 'time' | 'duration';

/** One way of answering an element; an element such as DV_CODED_TEXT | DV_TEXT has two. */
export interface FieldOption {
  type: FieldType;
  rmType: string;
  /** coded-search: SNOMED CT value set of the template, or one suggested for a free-text item. */
  ecl?: string;
  /** The value set is a suggestion of this demonstrator, not part of the template. */
  suggested?: boolean;
  /** coded-list and ordinal: allowed codes and their terminology. */
  codes?: OptCode[];
  terminology?: string;
  /** quantity: allowed units; empty when the template leaves the unit open. */
  units?: OptUnit[];
  range?: OptInterval | null;
  /** proportion: PROPORTION_KIND (2 = percent) and fixed denominator. */
  proportionType?: number;
  denominator?: number;
}

export interface FormNode {
  /** Id of the template node. */
  id: string;
  kind: 'group' | 'field';
  name: string;
  node: OptNode;
  required: boolean;
  repeats: boolean;
  options: FieldOption[];
  children: FormNode[];
}

export interface FieldValue {
  text?: string;
  code?: string;
  display?: string;
  number?: number | null;
  units?: string;
  bool?: boolean | null;
}

/** One filled-in copy of a form node. */
export interface FormInstance {
  def: FormNode;
  /** Index into `def.options`. */
  option: number;
  value: FieldValue;
  children: Map<string, FormInstance[]>;
}

const EVENT = /^(POINT_EVENT|INTERVAL_EVENT|EVENT)$/;
const GROUPS = new Set(['SECTION', 'CLUSTER']);

/** Nodes that become part of the form; slots, removed nodes and repeated events are left out. */
export function formChildren(node: OptNode): OptNode[] {
  const kept = node.children.filter((c) => c.kind !== 'slot' && !c.removed);
  const firstEvent = kept.find((c) => EVENT.test(c.rmType));
  return kept.filter((c) => !EVENT.test(c.rmType) || c === firstEvent);
}

/** HISTORY, ITEM_TREE and similar containers carry no meaning for the person filling in the form. */
export const isLifted = (node: OptNode): boolean =>
  !!node.parentId && node.kind !== 'element' && node.kind !== 'archetype_root' && !GROUPS.has(node.rmType);

const attribute = (dv: OptDataValue, name: string) => dv.attributes?.find((a) => a.attribute === name)?.constraint;

function parseRange(constraint: string | undefined): OptInterval | null {
  const m = constraint?.match(/^(>)?(-?[\d.]+)\.\.(<)?(-?[\d.]+)$/);
  if (m) return { lower: +m[2], upper: +m[4], lowerIncluded: !m[1], upperIncluded: !m[3] };
  const lower = constraint?.match(/^>(=)?(-?[\d.]+)$/);
  return lower ? { lower: +lower[2], upper: null, lowerIncluded: !!lower[1], upperIncluded: true } : null;
}

function fieldOption(dv: OptDataValue): FieldOption | null {
  const rmType = dv.rmType;
  switch (rmType) {
    case 'DV_TEXT':
      return { type: 'text', rmType };
    case 'DV_CODED_TEXT': {
      const cs = dv.codeSet;
      if (cs && (cs.kind === 'local' || cs.kind === 'external-list') && cs.codes.length) return { type: 'coded-list', rmType, codes: cs.codes, terminology: cs.terminology ?? 'local' };
      const ecl = eclForCodeSet(cs);
      return ecl ? { type: 'coded-search', rmType, ecl } : null;
    }
    case 'DV_ORDINAL':
      return dv.codeSet?.codes.length ? { type: 'ordinal', rmType, codes: dv.codeSet.codes, terminology: 'local' } : null;
    case 'DV_QUANTITY':
      return { type: 'quantity', rmType, units: dv.units ?? [] };
    case 'DV_PROPORTION': {
      const type = Number(attribute(dv, 'type') ?? NaN);
      const denominator = Number(attribute(dv, 'denominator') ?? NaN);
      const percent = type === 2 || denominator === 100;
      if (!percent) return null;
      return { type: 'proportion', rmType, proportionType: 2, denominator: 100, range: parseRange(attribute(dv, 'numerator')) ?? { lower: 0, upper: 100, lowerIncluded: true, upperIncluded: true } };
    }
    case 'DV_COUNT':
      return { type: 'count', rmType, range: parseRange(attribute(dv, 'magnitude')) };
    case 'DV_BOOLEAN':
      return { type: 'boolean', rmType };
    case 'DV_DATE_TIME':
      return { type: 'datetime', rmType };
    case 'DV_DATE':
      return { type: 'date', rmType };
    case 'DV_TIME':
      return { type: 'time', rmType };
    case 'DV_DURATION':
      return { type: 'duration', rmType };
    default:
      return null;
  }
}

/** Turn an operational template into the definition of a form. */
export function buildFormModel(template: OptTemplate): FormNode {
  const build = (node: OptNode): FormNode[] => {
    const children = node.kind === 'element' ? [] : formChildren(node).flatMap(build);
    if (isLifted(node)) return children;
    const isField = node.kind === 'element';
    // An element without constraints allows any data type: offer text.
    const values: OptDataValue[] = isField && !node.values.length ? [{ rmType: 'DV_TEXT', constraintType: '' }] : node.values;
    const options = isField ? values.map(fieldOption).filter((o): o is FieldOption => !!o) : [];
    // Free text that naturally is a search: offer the suggested SNOMED CT value set first.
    // DV_CODED_TEXT is a DV_TEXT, so a coded answer is valid where the archetype asks for text.
    const suggested = isField ? suggestedValueSet(node) : null;
    if (suggested && options.every((o) => o.type === 'text')) options.unshift({ type: 'coded-search', rmType: 'DV_CODED_TEXT', ecl: suggested.ecl, suggested: true });
    if (!isField && !children.length && node.parentId) return [];
    return [
      {
        id: node.id,
        kind: isField ? 'field' : 'group',
        name: node.name,
        node,
        required: (node.occurrences?.lower ?? 0) > 0,
        repeats: !!node.parentId && (node.occurrences?.upper == null || node.occurrences.upper > 1),
        options,
        children,
      },
    ];
  };
  return build(template.root)[0];
}

/** An empty copy of a form node, with one empty copy of each child. */
export function newInstance(def: FormNode): FormInstance {
  const units = def.options[0]?.units?.[0]?.units;
  return {
    def,
    option: 0,
    value: units ? { units } : {},
    children: new Map(def.children.map((c) => [c.id, [newInstance(c)]])),
  };
}

export const currentOption = (i: FormInstance): FieldOption | undefined => i.def.options[i.option];

export function hasValue(i: FormInstance): boolean {
  if (i.def.kind === 'group') return [...i.children.values()].some((list) => list.some(hasValue));
  const v = i.value;
  switch (currentOption(i)?.type) {
    case 'coded-search':
    case 'coded-list':
    case 'ordinal':
      return !!v.code;
    case 'quantity':
    case 'proportion':
    case 'count':
      return v.number != null && !Number.isNaN(v.number);
    case 'boolean':
      return v.bool != null;
    case undefined:
      return false;
    default:
      return !!v.text?.trim();
  }
}

/** Range that applies to the number typed in, if any. */
export function numberRange(i: FormInstance): OptInterval | null {
  const o = currentOption(i);
  if (o?.type === 'quantity') return o.units?.find((u) => u.units === i.value.units)?.magnitude ?? null;
  return o?.range ?? null;
}

const inRange = (n: number, r: OptInterval) =>
  (r.lower == null || (r.lowerIncluded ? n >= r.lower : n > r.lower)) && (r.upper == null || (r.upperIncluded ? n <= r.upper : n < r.upper));

export type FieldError = 'range' | 'integer' | 'duration';

/** Problem with what was typed in. Missing required items are reported by `missingRequired`. */
export function fieldError(i: FormInstance): FieldError | null {
  if (i.def.kind === 'group' || !hasValue(i)) return null;
  const o = currentOption(i)!;
  if (o.type === 'count' && !Number.isInteger(i.value.number)) return 'integer';
  if (o.type === 'quantity' || o.type === 'proportion' || o.type === 'count') {
    const r = numberRange(i);
    return r && !inRange(i.value.number!, r) ? 'range' : null;
  }
  if (o.type === 'duration' && !/^P(?=\d|T\d)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/.test(i.value.text!.trim())) return 'duration';
  return null;
}

/** A required item is only missing when its group has been started; optional empty groups are fine. */
export function missingRequired(i: FormInstance, parentStarted = true): FormInstance[] {
  if (i.def.kind === 'field') return i.def.required && parentStarted && i.def.options.length && !hasValue(i) ? [i] : [];
  const started = hasValue(i) || (i.def.required && parentStarted);
  return started ? [...i.children.values()].flatMap((list) => list.flatMap((x, n) => (n === 0 ? missingRequired(x, true) : []).concat(n > 0 && hasValue(x) ? missingRequired(x, true) : []))) : [];
}

/** Every field of the form, in display order. */
export function allFields(i: FormInstance): FormInstance[] {
  return i.def.kind === 'field' ? [i] : [...i.children.values()].flatMap((list) => list.flatMap(allFields));
}
