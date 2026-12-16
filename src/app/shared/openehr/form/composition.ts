import { JsonObject } from '../json-links';
import { OptCode, OptNode, OptTemplate } from '../opt-model';
import { codePhrase, dateTime, termMapping, text } from '../rm-builders';
import { suggestedValueBinding } from '../term-binding-catalog';
import { FieldValue, FormInstance, FormNode, currentOption, formChildren, hasValue, isLifted, newInstance } from './form-model';

export interface CompositionOptions {
  template: OptTemplate;
  /** ISO date/time of the recording. */
  time: string;
  /** Also record the suggested SNOMED CT concepts (term-binding-catalog.ts) as TERM_MAPPINGs. */
  suggestedMappings?: boolean;
  composerName?: string;
  /** Told about every ELEMENT written and the form field it came from. */
  track?: (element: JsonObject, field: FormInstance) => void;
}

const ENTRY = /^(OBSERVATION|EVALUATION|INSTRUCTION|ACTION|ADMIN_ENTRY)$/;
const SNOMED = 'SNOMED-CT';

/** SNOMED CT concepts for one local answer: the archetype's own binding first, else a suggestion. */
export function mappingsForCode(archetypeId: string | null, code: OptCode, suggested: boolean): { code: string; suggested: boolean }[] {
  const own = (code.bindings ?? []).filter((b) => b.family === 'SNOMED CT').map((b) => ({ code: b.code, suggested: false }));
  if (own.length || !suggested) return own;
  const s = suggestedValueBinding(archetypeId, code);
  return s ? [{ code: s.code, suggested: true }] : [];
}

function dataValue(i: FormInstance, o: CompositionOptions): JsonObject {
  const option = currentOption(i)!;
  const v = i.value;
  switch (option.type) {
    case 'coded-search':
      return { _type: 'DV_CODED_TEXT', value: v.display ?? v.code, defining_code: codePhrase(SNOMED, v.code!) };
    case 'coded-list':
    case 'ordinal': {
      const code = option.codes!.find((c) => c.code === v.code)!;
      const coded: JsonObject = { _type: 'DV_CODED_TEXT', value: code.text ?? code.code, defining_code: codePhrase(option.terminology ?? 'local', code.code) };
      const mappings = mappingsForCode(i.def.node.archetypeRootId, code, !!o.suggestedMappings);
      if (mappings.length) coded['mappings'] = mappings.map((m) => termMapping(SNOMED, m.code));
      return option.type === 'ordinal' ? { _type: 'DV_ORDINAL', value: code.ordinal, symbol: coded } : coded;
    }
    case 'quantity':
      return { _type: 'DV_QUANTITY', magnitude: v.number, units: v.units };
    case 'proportion':
      return { _type: 'DV_PROPORTION', numerator: v.number, denominator: option.denominator, type: option.proportionType };
    case 'count':
      return { _type: 'DV_COUNT', magnitude: v.number };
    case 'boolean':
      return { _type: 'DV_BOOLEAN', value: v.bool };
    default:
      return { _type: option.rmType, value: v.text!.trim() };
  }
}

/**
 * Build openEHR canonical JSON (abridged: no feeder audit, links or UIDs) from a filled-in form.
 * Only items with a value are included. Returns null while the form is empty.
 */
export function buildComposition(root: FormInstance, o: CompositionOptions): JsonObject | null {
  if (!hasValue(root)) return null;

  const locatable = (node: OptNode): JsonObject => ({
    _type: node.rmType === 'EVENT' ? 'POINT_EVENT' : node.rmType,
    name: text(node.name),
    archetype_node_id: node.archetypeId ?? node.nodeId,
  });

  const build = (node: OptNode, instance: FormInstance): JsonObject | null => {
    const out = locatable(node);
    if (node.kind === 'element') {
      if (!hasValue(instance)) return null;
      out['value'] = dataValue(instance, o);
      o.track?.(out, instance);
      return out;
    }
    if (node.kind === 'archetype_root') {
      out['archetype_details'] = {
        archetype_id: { value: node.archetypeId },
        ...(node.parentId ? {} : { template_id: { value: o.template.templateId } }),
        rm_version: '1.0.4',
      };
    }
    if (ENTRY.test(node.rmType)) out['subject'] = { _type: 'PARTY_SELF' };
    if (node.rmType === 'HISTORY') out['origin'] = dateTime(o.time);
    if (out['_type'].endsWith('_EVENT')) out['time'] = dateTime(o.time);

    let filled = false;
    for (const child of formChildren(node)) {
      const parts = isLifted(child)
        ? [build(child, instance)]
        : (instance.children.get(child.id) ?? []).map((x) => (hasValue(x) ? build(child, x) : null));
      for (const part of parts) {
        if (!part) continue;
        filled = true;
        const attr = child.rmAttribute!;
        if (child.attribute?.multiple) (out[attr] ??= []).push(part);
        else out[attr] = part;
      }
    }
    return filled ? out : null;
  };

  const doc = build(o.template.root, root);
  if (doc && o.template.root.rmType === 'COMPOSITION') {
    const { _type, name, archetype_node_id, archetype_details, context, ...rest } = doc;
    return {
      _type, name, archetype_node_id, archetype_details,
      language: codePhrase('ISO_639-1', o.template.language || 'en'),
      category: { _type: 'DV_CODED_TEXT', value: 'event', defining_code: codePhrase('openehr', '433') },
      composer: { _type: 'PARTY_IDENTIFIED', name: o.composerName ?? 'Demo clinician' },
      context: { ...(context ?? {}), _type: 'EVENT_CONTEXT', start_time: dateTime(o.time) },
      ...rest,
    };
  }
  return doc;
}

function readValue(i: FormInstance, dv: JsonObject): void {
  const rmType: string = dv['_type'];
  const code = rmType === 'DV_ORDINAL' ? dv['symbol']?.defining_code : dv['defining_code'];
  const option = i.def.options.findIndex((x) => {
    if (x.rmType !== rmType) return false;
    return x.type === 'coded-list' ? x.codes!.some((c) => c.code === code?.code_string) : true;
  });
  if (option < 0) return;
  i.option = option;
  const value: FieldValue = {};
  if (code) {
    value.code = code.code_string;
    value.display = rmType === 'DV_ORDINAL' ? dv['symbol'].value : dv['value'];
  } else if (rmType === 'DV_QUANTITY') {
    value.number = dv['magnitude'];
    value.units = dv['units'];
  } else if (rmType === 'DV_PROPORTION') {
    value.number = dv['numerator'];
  } else if (rmType === 'DV_COUNT') {
    value.number = dv['magnitude'];
  } else if (rmType === 'DV_BOOLEAN') {
    value.bool = dv['value'];
  } else {
    value.text = dv['value'];
  }
  i.value = value;
}

/** Fill a new form from canonical JSON: the reverse of `buildComposition`. Unknown parts are ignored. */
export function readComposition(def: FormNode, json: JsonObject): FormInstance {
  const root = newInstance(def);
  const defs = new Map<string, FormNode>();
  const index = (d: FormNode) => {
    defs.set(d.id, d);
    d.children.forEach(index);
  };
  index(def);

  const fill = (node: OptNode, obj: JsonObject, instance: FormInstance) => {
    const used = new Set<string>();
    for (const child of formChildren(node)) {
      const raw = obj[child.rmAttribute!];
      const candidates: JsonObject[] = raw == null ? [] : Array.isArray(raw) ? raw : [raw];
      const matches = candidates.filter(
        (x) => x['archetype_node_id'] === (child.archetypeId ?? child.nodeId) && (!child.namePredicate || x['name']?.value === child.name),
      );
      for (const match of matches) {
        if (isLifted(child)) {
          fill(child, match, instance);
          continue;
        }
        const childDef = defs.get(child.id);
        if (!childDef) continue;
        const target = newInstance(childDef);
        if (child.kind === 'element') readValue(target, match['value'] ?? {});
        else fill(child, match, target);
        const list = used.has(child.id) ? instance.children.get(child.id)! : [];
        used.add(child.id);
        instance.children.set(child.id, [...list, target]);
      }
    }
  };
  fill(def.node, json, root);
  return root;
}
