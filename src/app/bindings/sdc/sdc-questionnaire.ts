import { LINKED_SOURCE_PLACEHOLDER, isLinkedBinding } from '../linked-binding/linked-binding.utils';
import {
  DEFAULT_PREFERRED_TERMINOLOGY_SERVER,
  ExtractFixedValue,
  ExtractSpec,
  FHIR_VARIABLE,
  QUESTIONNAIRE_ITEM_CONTROL,
  QUESTIONNAIRE_UNIT,
  QUESTIONNAIRE_UNIT_OPTION,
  SDC_ANSWER_EXPRESSION,
  SDC_CALCULATED_EXPRESSION,
  SDC_DEFINITION_EXTRACT,
  SDC_DEFINITION_EXTRACT_VALUE,
  SDC_OBSERVATION_EXTRACT,
  SDC_PREFERRED_TERMINOLOGY_SERVER,
  SNOMED_INTERNATIONAL_MODULE_URI,
  SNOMED_SYSTEM,
  elementDefinitionUrl,
  structureDefinitionUrl
} from './sdc-constants';
import { slugify } from './sdc-keys';

/**
 * Builds an SDC (4.0.0, FHIR R4) Questionnaire from a bindings spec.
 *
 * Extraction is declared in the spec and exported with the SDC extraction extensions:
 * - `spec.extract` / Group `extract`: `{ resource }` -> `definitionExtract` (+ `definitionExtractValue`
 *   for `fixedValues`), `{ observation }` -> `observationExtract`.
 * - binding `definition` (e.g. `Condition.code`) -> `item.definition`.
 * A spec without any `extract` keeps observation-based extraction at the root.
 * A form-level `{ resource }` is exported on a wrapping group so the resource is only extracted when
 * the form has answers.
 */

export interface QuestionnaireSpec {
  title?: string;
  bindings?: any[];
  extract?: ExtractSpec;
}

export interface BuildQuestionnaireOptions {
  /** FHIR terminology server declared as `preferredTerminologyServer` on coded items. */
  terminologyServer?: string;
}

/** Linkage between bindings and Questionnaire items, shared with the QuestionnaireResponse builder. */
export interface QuestionnaireLayout {
  linkIds: Map<any, string>;
  /** linkId of the group that wraps the whole form for a form-level definition extract. */
  wrapperLinkId?: string;
}

const CODED_TYPES = ['Select (Single)', 'Select (Multiple)', 'Options', 'Autocomplete', 'Multi-prefix search select', 'Checkbox multiple'];

/** Same rule as TerminologyService.stripEclTermAnnotations: term annotations break some servers. */
function stripEclTermAnnotations(ecl: string): string {
  return ecl ? ecl.replace(/\|[^|]*\|/g, ' ').replace(/\s+/g, ' ').trim() : ecl;
}

export function questionnaireLayout(spec: QuestionnaireSpec): QuestionnaireLayout {
  const linkIds = new Map<any, string>();
  (spec.bindings ?? []).forEach((binding, index) => {
    const linkId = `${index + 1}`;
    linkIds.set(binding, linkId);
    (binding.bindings ?? []).forEach((child: any, childIndex: number) => linkIds.set(child, `${linkId}.${childIndex + 1}`));
  });
  return {
    linkIds,
    wrapperLinkId: spec.extract?.resource ? slugify(spec.extract.resource) : undefined
  };
}

export function isQuantityBinding(binding: any): boolean {
  return binding?.type === 'Decimal' && !!binding.unit;
}

export function buildQuestionnaire(spec: QuestionnaireSpec, options: BuildQuestionnaireOptions = {}): any {
  const layout = questionnaireLayout(spec);
  const bindings = spec.bindings ?? [];
  const usesDefinitionExtract = !!spec.extract?.resource || bindings.some(b => !!b.extract?.resource);
  const rootObservation = spec.extract?.observation ?? !usesDefinitionExtract;

  const context: BuildContext = { spec, layout, options, rootObservation };
  const items = bindings.map(binding => buildItem(binding, context)).filter(item => !!item);

  const slug = slugify(spec.title);
  const questionnaire: any = {
    resourceType: 'Questionnaire',
    url: `https://ihtsdo.github.io/sct-implementation-demonstrator/fhir/Questionnaire/${slug}`,
    name: slug.replace(/-/g, '_'),
    title: spec.title,
    status: 'draft',
    subjectType: ['Patient'],
    extension: [],
    item: items
  };

  if (rootObservation) {
    questionnaire.extension.push(observationExtract(true));
  }
  if (spec.extract?.resource && layout.wrapperLinkId) {
    questionnaire.item = [{
      linkId: layout.wrapperLinkId,
      text: spec.title,
      type: 'group',
      extension: [
        definitionExtract(spec.extract.resource),
        ...(spec.extract.fixedValues ?? []).map(definitionExtractValue),
        ...(rootObservation ? [observationExtract(false)] : [])
      ],
      item: items
    }];
  }
  if (!questionnaire.extension.length) {
    delete questionnaire.extension;
  }
  return questionnaire;
}

interface BuildContext {
  spec: QuestionnaireSpec;
  layout: QuestionnaireLayout;
  options: BuildQuestionnaireOptions;
  rootObservation: boolean;
}

function buildItem(binding: any, context: BuildContext): any {
  const type = questionnaireItemType(binding);
  if (!type) {
    return null;
  }
  const item: any = {
    linkId: context.layout.linkIds.get(binding),
    text: binding.title,
    type
  };
  const extension: any[] = [];

  if (binding.definition) {
    item.definition = elementDefinitionUrl(binding.definition);
  }
  if (binding.code?.code) {
    item.code = [{ system: binding.code.system ?? SNOMED_SYSTEM, code: binding.code.code, display: binding.code.display }];
  }

  if (binding.type === 'Group') {
    // Repeating row of fields: SDC grid table (gtable), one group instance per row.
    extension.push(itemControl('gtable', 'Group table'));
    if (binding.repeatable) {
      item.repeats = true;
    }
    if (binding.extract?.resource) {
      extension.push(definitionExtract(binding.extract.resource));
      if (context.rootObservation && !binding.extract.observation) {
        extension.push(observationExtract(false));
      }
    }
    extension.push(...(binding.extract?.fixedValues ?? []).map(definitionExtractValue));
    extension.push(...(binding.fixedValues ?? []).map(definitionExtractValue));
    item.item = (binding.bindings ?? []).map((child: any) => buildItem(child, context)).filter((child: any) => !!child);
  } else {
    if (CODED_TYPES.includes(binding.type)) {
      addAnswers(item, extension, binding, context);
    }
    if (binding.type === 'Autocomplete') {
      extension.push(itemControl('autocomplete', 'Auto-complete'));
    }
    if (binding.type === 'Select (Multiple)' || binding.type === 'Checkbox multiple' || binding.repeatable) {
      item.repeats = true;
    }
    if (binding.type === 'Calculated') {
      item.readOnly = true;
      extension.push(...calculatedExpression(binding, context));
    }
    if (binding.unit) {
      const unit = { system: binding.unit.system ?? SNOMED_SYSTEM, code: binding.unit.code, display: binding.unit.display };
      extension.push(isQuantityBinding(binding)
        ? { url: QUESTIONNAIRE_UNIT_OPTION, valueCoding: unit }
        : { url: QUESTIONNAIRE_UNIT, valueCoding: unit });
    }
    extension.push(...(binding.fixedValues ?? []).map(definitionExtractValue));
  }

  if (extension.length) {
    item.extension = extension;
  }
  return item;
}

function questionnaireItemType(binding: any): string | null {
  switch (binding.type) {
    case 'Section header':
      return 'display';
    case 'Select (Single)':
    case 'Select (Multiple)':
    case 'Options':
    case 'Checkbox multiple':
    case 'Autocomplete':
    case 'Multi-prefix search select':
      // R4 choice items accept answerOption.valueString for uncoded fixed options.
      return 'choice';
    case 'Text box':
      return 'text';
    case 'Integer':
      return 'integer';
    case 'Decimal':
      return isQuantityBinding(binding) ? 'quantity' : 'decimal';
    case 'Calculated':
      return 'decimal';
    case 'Checkbox':
      return 'boolean';
    case 'Group':
      return 'group';
    default:
      console.warn(`Unhandled binding type: ${binding.type}`);
      return null;
  }
}

function addAnswers(item: any, extension: any[], binding: any, context: BuildContext): void {
  if (isLinkedBinding(binding)) {
    addLinkedAnswerExpression(item, extension, binding, context);
    return;
  }
  if (binding.options?.length && !binding.ecl && !binding.valueSetUrl) {
    // Fixed list of answers (with or without codes).
    item.answerOption = binding.options.map((option: any) => option.code
      ? { valueCoding: { system: option.system ?? SNOMED_SYSTEM, code: option.code, display: option.display } }
      : { valueString: option.display });
    return;
  }
  extension.push({
    url: SDC_PREFERRED_TERMINOLOGY_SERVER,
    valueUrl: context.options.terminologyServer ?? DEFAULT_PREFERRED_TERMINOLOGY_SERVER
  });
  const valueSet = binding.valueSetUrl?.trim();
  item.answerValueSet = valueSet
    || `${SNOMED_INTERNATIONAL_MODULE_URI}?fhir_vs=ecl/${encodeURIComponent(stripEclTermAnnotations(binding.ecl ?? ''))}`;
}

/**
 * SDC answerExpression (x-fhir-query) that expands the linked ECL with the source item's answer
 * embedded, plus enableWhen so the item opens once the source is answered.
 */
function addLinkedAnswerExpression(item: any, extension: any[], binding: any, context: BuildContext): void {
  const source = (context.spec.bindings ?? []).find(b => b.id === binding.linkedFrom);
  const sourceLinkId = source ? context.layout.linkIds.get(source) : undefined;
  if (!sourceLinkId) {
    return;
  }
  const sourceCode = `{{%resource.repeat(item).where(linkId='${sourceLinkId}').answer.value.code}}`;
  const ecl = stripEclTermAnnotations(binding.eclTemplate ?? '')
    .split(LINKED_SOURCE_PLACEHOLDER)
    .map((part: string) => encodeURIComponent(part))
    .join(sourceCode);
  extension.push({
    url: SDC_ANSWER_EXPRESSION,
    valueExpression: {
      language: 'application/x-fhir-query',
      expression: `ValueSet/$expand?url=${SNOMED_INTERNATIONAL_MODULE_URI}?fhir_vs=ecl%2F${ecl}`
    }
  });
  item.enableWhen = [{ question: sourceLinkId, operator: 'exists', answerBoolean: true }];
}

/**
 * SDC calculated item: one `variable` per referenced field (its answer value, by linkId) and the
 * spec's FHIRPath `calculatedExpression` unchanged. Quantity answers contribute their numeric value.
 */
function calculatedExpression(binding: any, context: BuildContext): any[] {
  const expression: string = binding.calculatedExpression ?? '';
  const names = new Set<string>();
  for (const match of expression.matchAll(/%([A-Za-z_][A-Za-z0-9_]*)/g)) {
    names.add(match[1]);
  }
  const extensions: any[] = [];
  names.forEach(name => {
    const source = (context.spec.bindings ?? []).find(b => b.id === name);
    const linkId = source ? context.layout.linkIds.get(source) : undefined;
    if (!linkId) {
      return;
    }
    const value = isQuantityBinding(source) ? 'answer.value.value' : 'answer.value';
    extensions.push({
      url: FHIR_VARIABLE,
      valueExpression: {
        name,
        language: 'text/fhirpath',
        expression: `%resource.repeat(item).where(linkId='${linkId}').${value}`
      }
    });
  });
  extensions.push({
    url: SDC_CALCULATED_EXPRESSION,
    valueExpression: { description: binding.title, language: 'text/fhirpath', expression }
  });
  return extensions;
}

function itemControl(code: string, display: string): any {
  return {
    url: QUESTIONNAIRE_ITEM_CONTROL,
    valueCodeableConcept: {
      coding: [{ system: 'http://hl7.org/fhir/questionnaire-item-control', code, display }]
    }
  };
}

function observationExtract(value: boolean): any {
  return { url: SDC_OBSERVATION_EXTRACT, valueBoolean: value };
}

function definitionExtract(resourceType: string): any {
  return {
    url: SDC_DEFINITION_EXTRACT,
    extension: [{ url: 'definition', valueCanonical: structureDefinitionUrl(resourceType) }]
  };
}

function definitionExtractValue(fixed: ExtractFixedValue): any {
  const extension: any[] = [{ url: 'definition', valueUri: elementDefinitionUrl(fixed.path) }];
  if (fixed.expression) {
    extension.push({ url: 'expression', valueExpression: { language: 'text/fhirpath', expression: fixed.expression } });
  } else {
    const valueKey = Object.keys(fixed).find(key => key.startsWith('value'));
    if (valueKey) {
      extension.push({ url: 'fixed-value', [valueKey]: fixed[valueKey] });
    }
  }
  return { url: SDC_DEFINITION_EXTRACT_VALUE, extension };
}
