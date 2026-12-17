/** Canonical URLs used by the SDC (Structured Data Capture 4.0.0, FHIR R4) export and extraction. */

export const SNOMED_SYSTEM = 'http://snomed.info/sct';
export const SNOMED_INTERNATIONAL_MODULE_URI = 'http://snomed.info/sct/900000000000207008';
export const FHIR_STRUCTURE_DEFINITION_BASE = 'http://hl7.org/fhir/StructureDefinition/';

const SDC = 'http://hl7.org/fhir/uv/sdc/StructureDefinition/';
export const SDC_OBSERVATION_EXTRACT = `${SDC}sdc-questionnaire-observationExtract`;
export const SDC_DEFINITION_EXTRACT = `${SDC}sdc-questionnaire-definitionExtract`;
export const SDC_DEFINITION_EXTRACT_VALUE = `${SDC}sdc-questionnaire-definitionExtractValue`;
export const SDC_CALCULATED_EXPRESSION = `${SDC}sdc-questionnaire-calculatedExpression`;
export const SDC_ANSWER_EXPRESSION = `${SDC}sdc-questionnaire-answerExpression`;
export const SDC_PREFERRED_TERMINOLOGY_SERVER = `${SDC}sdc-questionnaire-preferredTerminologyServer`;

export const QUESTIONNAIRE_ITEM_CONTROL = 'http://hl7.org/fhir/StructureDefinition/questionnaire-itemControl';
export const QUESTIONNAIRE_UNIT = 'http://hl7.org/fhir/StructureDefinition/questionnaire-unit';
export const QUESTIONNAIRE_UNIT_OPTION = 'http://hl7.org/fhir/StructureDefinition/questionnaire-unitOption';
export const FHIR_VARIABLE = 'http://hl7.org/fhir/StructureDefinition/variable';

export const DEFAULT_PREFERRED_TERMINOLOGY_SERVER = 'https://snomedbrowser.org/fhir';

/**
 * Extraction settings a spec (form root) or a Group binding can declare.
 *
 * - `resource`: definition-based extraction; one resource of this type per answered form/group row.
 * - `observation`: observation-based extraction for coded items in scope.
 * - `fixedValues`: values that no item provides (status, category, subject...).
 */
export interface ExtractSpec {
  resource?: string;
  observation?: boolean;
  fixedValues?: ExtractFixedValue[];
}

/**
 * A `definitionExtractValue`: `path` is the element id (e.g. `Condition.clinicalStatus`) and either
 * `expression` (FHIRPath over the QuestionnaireResponse) or one `value[x]` key with the fixed value.
 */
export interface ExtractFixedValue {
  path: string;
  expression?: string;
  [valueKey: string]: any;
}

export function structureDefinitionUrl(resourceType: string): string {
  return `${FHIR_STRUCTURE_DEFINITION_BASE}${resourceType}`;
}

/** `Condition.code` -> `http://hl7.org/fhir/StructureDefinition/Condition#Condition.code`. */
export function elementDefinitionUrl(path: string): string {
  return `${structureDefinitionUrl(path.split('.')[0])}#${path}`;
}

/** Element id from an `item.definition` / extract `definition` value, or null when it is not one. */
export function elementPathFromDefinition(definition: string | undefined): string | null {
  const hash = definition?.indexOf('#') ?? -1;
  return definition && hash >= 0 ? definition.slice(hash + 1) : null;
}

export function resourceTypeFromCanonical(canonical: string): string {
  return canonical.split('#')[0].split('|')[0].split('/').pop() ?? '';
}
