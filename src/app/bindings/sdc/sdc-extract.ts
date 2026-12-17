import {
  QUESTIONNAIRE_UNIT,
  SDC_DEFINITION_EXTRACT,
  SDC_DEFINITION_EXTRACT_VALUE,
  SDC_OBSERVATION_EXTRACT,
  elementPathFromDefinition,
  resourceTypeFromCanonical
} from './sdc-constants';

/**
 * Client-side SDC `$extract` for the subset of SDC 4.0.0 the bindings export uses:
 * - observation-based extraction (`observationExtract`, inherited, overridable per item);
 * - definition-based extraction (`definitionExtract` on the root or a group, `item.definition`,
 *   group items bound to backbone elements, `definitionExtractValue` with a fixed value or a
 *   `%resource.<element>` expression over the QuestionnaireResponse).
 * Returns a transaction Bundle with one POST entry per extracted resource.
 */

/** Elements that repeat (0..*), by name or by full path when the name alone is ambiguous. */
const REPEATING_NAMES = new Set([
  'category', 'note', 'extension', 'evidence', 'coding', 'identifier', 'performer', 'reasonCode',
  'reasonReference', 'bodySite', 'interpretation', 'component', 'hasMember', 'derivedFrom', 'basedOn',
  'partOf', 'supportingInfo', 'orderDetail', 'stage', 'insurance', 'specimen', 'replaces'
]);
const REPEATING_PATHS = new Set(['Condition.evidence.code', 'Condition.stage.assessment']);

/** Elements typed CodeableConcept, so a Coding answer is wrapped in `{ coding: [...] }`. */
const CODEABLE_CONCEPT_NAMES = new Set([
  'code', 'clinicalStatus', 'verificationStatus', 'category', 'severity', 'valueCodeableConcept',
  'bodySite', 'reasonCode', 'method', 'interpretation', 'orderDetail', 'performerType', 'asNeededCodeableConcept'
]);

interface Target {
  resource: any;
  path: string;
  node: any;
}

interface Scope {
  observation: boolean;
  target?: Target;
}

interface ExtractContext {
  response: any;
  entries: any[];
}

export function extractBundle(questionnaire: any, response: any): any {
  const context: ExtractContext = { response, entries: [] };
  const rootScope: Scope = { observation: observationFlag(questionnaire) ?? false };

  const rootResource = definitionExtractType(questionnaire);
  if (rootResource) {
    // A root definitionExtract always extracts, even without answers.
    rootScope.target = startResource(rootResource, questionnaire, context);
  }
  processItems(questionnaire.item ?? [], response.item ?? [], rootScope, context);
  if (rootScope.target) {
    addEntry(rootScope.target.resource, context);
  }

  return {
    resourceType: 'Bundle',
    type: 'transaction',
    entry: context.entries
  };
}

function processItems(questionItems: any[], answerItems: any[], scope: Scope, context: ExtractContext): void {
  answerItems.forEach(answerItem => {
    const questionItem = questionItems.find(item => item.linkId === answerItem.linkId);
    if (questionItem) {
      processItem(questionItem, answerItem, scope, context);
    }
  });
}

function processItem(questionItem: any, answerItem: any, parentScope: Scope, context: ExtractContext): void {
  const scope: Scope = { ...parentScope, observation: observationFlag(questionItem) ?? parentScope.observation };
  if (!hasAnswers(answerItem)) {
    return;
  }

  // New resource for this item (one per repetition of a repeating group).
  const resourceType = definitionExtractType(questionItem);
  let ownTarget: Target | undefined;
  if (resourceType) {
    ownTarget = startResource(resourceType, questionItem, context);
    scope.target = ownTarget;
  } else if (questionItem.type === 'group' && questionItem.definition && scope.target) {
    // Group bound to a backbone element: one new element instance per group repetition.
    const path = elementPathFromDefinition(questionItem.definition);
    if (path && sameResource(path, scope.target)) {
      const node = ensurePath(scope.target, path);
      scope.target = { ...scope.target, path, node };
      applyFixedValues(questionItem, scope.target, context);
    }
  }

  const answers: any[] = answerItem.answer ?? [];
  if (answers.length) {
    const path = elementPathFromDefinition(questionItem.definition);
    if (path && scope.target && sameResource(path, scope.target)) {
      assign(scope.target, path, answers.map(answerValue), questionItem, context);
    } else if (scope.observation && questionItem.code?.length) {
      answers.forEach(answer => addEntry(observationFor(questionItem, answer, context.response), context));
    }
  }

  processItems(questionItem.item ?? [], answerItem.item ?? [], scope, context);

  if (ownTarget) {
    addEntry(ownTarget.resource, context);
  }
}

function startResource(resourceType: string, element: any, context: ExtractContext): Target {
  const resource: any = { resourceType };
  const target: Target = { resource, path: resourceType, node: resource };
  applyFixedValues(element, target, context);
  return target;
}

/** Apply the element's `definitionExtractValue`s that belong to the target's resource. */
function applyFixedValues(element: any, target: Target, context: ExtractContext): void {
  (element.extension ?? [])
    .filter((ext: any) => ext.url === SDC_DEFINITION_EXTRACT_VALUE)
    .forEach((ext: any) => {
      const path = elementPathFromDefinition(subExtension(ext, 'definition')?.valueUri);
      if (!path || !sameResource(path, target)) {
        return;
      }
      const value = fixedValue(ext, context.response);
      if (value !== undefined) {
        setPath(nodeFor(target, path), relativeSegments(target, path), [value], baseFor(target, path));
      }
    });
}

function fixedValue(ext: any, response: any): any {
  const fixed = subExtension(ext, 'fixed-value');
  if (fixed) {
    const key = Object.keys(fixed).find(k => k.startsWith('value'));
    return key ? fixed[key] : undefined;
  }
  const expression: string | undefined = subExtension(ext, 'expression')?.valueExpression?.expression;
  // Only `%resource.<element>` (an element of the QuestionnaireResponse) is supported.
  const match = expression?.match(/^%resource\.([A-Za-z]+)$/);
  return match ? response?.[match[1]] : undefined;
}

/** Assign answers to `path`; item-level fixed values go in the same parent element instance. */
function assign(target: Target, path: string, values: any[], questionItem: any, context: ExtractContext): void {
  const base = baseFor(target, path);
  const visited = setPath(nodeFor(target, path), relativeSegments(target, path), values, base);

  (questionItem.extension ?? [])
    .filter((ext: any) => ext.url === SDC_DEFINITION_EXTRACT_VALUE)
    .forEach((ext: any) => {
      const fixedPath = elementPathFromDefinition(subExtension(ext, 'definition')?.valueUri);
      const value = fixedValue(ext, context.response);
      if (!fixedPath || value === undefined || !sameResource(fixedPath, target)) {
        return;
      }
      // Walk up to the deepest element shared with the answer path.
      const common = commonPrefix(path, fixedPath);
      const node = visited.get(common) ?? nodeFor(target, fixedPath);
      const nodePath = visited.has(common) ? common : baseFor(target, fixedPath);
      setPath(node, fixedPath.slice(nodePath.length + 1).split('.'), [value], nodePath);
    });
}

/**
 * Set `segments` under `node` (whose path is `nodePath`), creating intermediate elements; repeating
 * intermediates get a new instance, a repeating leaf collects every value. Returns visited nodes.
 */
function setPath(node: any, segments: string[], values: any[], nodePath: string): Map<string, any> {
  const visited = new Map<string, any>([[nodePath, node]]);
  let current = node;
  let currentPath = nodePath;
  segments.slice(0, -1).forEach(segment => {
    const path = `${currentPath}.${segment}`;
    let child: any;
    if (isRepeating(path)) {
      child = {};
      (current[segment] ??= []).push(child);
    } else {
      child = current[segment] ??= {};
    }
    current = child;
    currentPath = path;
    visited.set(path, current);
  });

  const leaf = segments[segments.length - 1];
  const leafPath = `${currentPath}.${leaf}`;
  const converted = values.map(value => convert(value, leaf)).filter(value => value !== undefined && value !== null);
  if (!converted.length) {
    return visited;
  }
  if (isRepeating(leafPath)) {
    (current[leaf] ??= []).push(...converted);
  } else {
    if (converted.length > 1) {
      console.warn(`SDC extract: several answers for single element ${leafPath}; keeping the first`);
    }
    const value = converted[0];
    const existing = current[leaf];
    current[leaf] = isPlainObject(existing) && isPlainObject(value) ? { ...existing, ...value } : value;
  }
  return visited;
}

/** Create (or reuse) the element at `path`; a repeating last segment always gets a new instance. */
function ensurePath(target: Target, path: string): any {
  let current = nodeFor(target, path);
  let currentPath = baseFor(target, path);
  for (const segment of relativeSegments(target, path)) {
    const next = `${currentPath}.${segment}`;
    if (isRepeating(next)) {
      const child = {};
      (current[segment] ??= []).push(child);
      current = child;
    } else {
      current = current[segment] ??= {};
    }
    currentPath = next;
  }
  return current;
}

/** Type-cast a QuestionnaireResponse answer value (or a fixed value) to the target element. */
function convert(value: any, elementName: string): any {
  if (!value || typeof value !== 'object' || !('__answerType' in value)) {
    return value;
  }
  const { __answerType: type, value: raw } = value;
  const wantsCodeableConcept = CODEABLE_CONCEPT_NAMES.has(elementName) || elementName.endsWith('CodeableConcept');
  const wantsQuantity = elementName === 'valueQuantity' || elementName.endsWith('Quantity');
  switch (type) {
    case 'Coding':
      if (wantsQuantity) {
        return { unit: raw.display, system: raw.system, code: raw.code };
      }
      return wantsCodeableConcept ? { coding: [raw] } : raw;
    case 'string':
      return wantsCodeableConcept ? { text: raw } : raw;
    case 'decimal':
    case 'integer':
      return wantsQuantity ? { value: raw } : raw;
    default:
      return raw;
  }
}

function answerValue(answer: any): any {
  const key = Object.keys(answer).find(k => k.startsWith('value'));
  if (!key) {
    return undefined;
  }
  const type = key.slice('value'.length);
  return { __answerType: type === 'Coding' || type === 'Quantity' ? type : type.toLowerCase(), value: answer[key] };
}

/** Observation-based extraction for one answer (SDC 4.0.0 "Observation-based extraction"). */
function observationFor(questionItem: any, answer: any, response: any): any {
  const observation: any = {
    resourceType: 'Observation',
    status: 'final',
    code: { coding: questionItem.code.map((c: any) => ({ system: c.system, code: c.code, display: c.display })) }
  };
  if (response.subject) {
    observation.subject = response.subject;
  }
  if (response.encounter) {
    observation.encounter = response.encounter;
  }
  if (response.authored) {
    observation.effectiveDateTime = response.authored;
    observation.issued = response.authored;
  }
  if (response.author) {
    observation.performer = [response.author];
  }
  if (answer.valueCoding) {
    observation.valueCodeableConcept = { coding: [answer.valueCoding] };
  } else if (answer.valueQuantity) {
    observation.valueQuantity = answer.valueQuantity;
  } else if (answer.valueDecimal !== undefined) {
    // Observation.value[x] has no decimal: cast to Quantity with the item's unit, if any.
    const unit = (questionItem.extension ?? []).find((ext: any) => ext.url === QUESTIONNAIRE_UNIT)?.valueCoding;
    observation.valueQuantity = unit
      ? { value: answer.valueDecimal, unit: unit.display, system: unit.system, code: unit.code }
      : { value: answer.valueDecimal };
  } else if (answer.valueInteger !== undefined) {
    observation.valueInteger = answer.valueInteger;
  } else if (answer.valueString !== undefined) {
    observation.valueString = answer.valueString;
  } else if (answer.valueBoolean !== undefined) {
    observation.valueBoolean = answer.valueBoolean;
  }
  return observation;
}

function addEntry(resource: any, context: ExtractContext): void {
  context.entries.push({
    fullUrl: `urn:uuid:${crypto.randomUUID()}`,
    resource,
    request: { method: 'POST', url: resource.resourceType }
  });
}

function observationFlag(element: any): boolean | undefined {
  const ext = (element.extension ?? []).find((e: any) => e.url === SDC_OBSERVATION_EXTRACT);
  return ext ? ext.valueBoolean !== false : undefined;
}

function definitionExtractType(element: any): string | null {
  const ext = (element.extension ?? []).find((e: any) => e.url === SDC_DEFINITION_EXTRACT);
  const canonical = ext ? subExtension(ext, 'definition')?.valueCanonical : null;
  return canonical ? resourceTypeFromCanonical(canonical) : null;
}

function subExtension(ext: any, url: string): any {
  return (ext.extension ?? []).find((e: any) => e.url === url);
}

function hasAnswers(item: any): boolean {
  return !!item.answer?.length || (item.item ?? []).some(hasAnswers);
}

function sameResource(path: string, target: Target): boolean {
  return path.split('.')[0] === target.resource.resourceType;
}

/** Inside the target's current element when the path is below it, else from the resource root. */
function baseFor(target: Target, path: string): string {
  return path.startsWith(`${target.path}.`) ? target.path : target.resource.resourceType;
}

function nodeFor(target: Target, path: string): any {
  return path.startsWith(`${target.path}.`) ? target.node : target.resource;
}

function relativeSegments(target: Target, path: string): string[] {
  return path.slice(baseFor(target, path).length + 1).split('.');
}

function commonPrefix(a: string, b: string): string {
  const left = a.split('.');
  const right = b.split('.');
  const shared: string[] = [];
  for (let i = 0; i < Math.min(left.length, right.length) - 1 && left[i] === right[i]; i++) {
    shared.push(left[i]);
  }
  return shared.join('.');
}

function isRepeating(path: string): boolean {
  return REPEATING_PATHS.has(path) || REPEATING_NAMES.has(path.split('.').pop() ?? '');
}

function isPlainObject(value: any): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
