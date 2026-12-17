import {
  SDC_DEFINITION_EXTRACT,
  SDC_DEFINITION_EXTRACT_VALUE,
  SDC_OBSERVATION_EXTRACT,
  QUESTIONNAIRE_UNIT_OPTION
} from './sdc-constants';
import { extractBundle } from './sdc-extract';
import { groupCellKey, rowKey, slugify } from './sdc-keys';
import { buildQuestionnaire } from './sdc-questionnaire';
import { buildQuestionnaireResponse, toAnswer } from './sdc-response';

const SCT = 'http://snomed.info/sct';
const SUBJECT = { reference: 'Patient/123' };
const AUTHORED = '2026-12-14T12:00:00Z';

const sct = (code: string, display: string) => ({ system: SCT, code, display });

/** spec + captured values -> Questionnaire, QuestionnaireResponse and extracted resources. */
function run(spec: any, output: Record<string, any>) {
  const questionnaire = buildQuestionnaire(spec);
  const response = buildQuestionnaireResponse(spec, output, {
    questionnaireUrl: questionnaire.url,
    subject: SUBJECT,
    authored: AUTHORED
  });
  const bundle = extractBundle(questionnaire, response);
  return { questionnaire, response, bundle, resources: bundle.entry.map((entry: any) => entry.resource) };
}

const ext = (element: any, url: string) => (element.extension ?? []).filter((e: any) => e.url === url);

/** Minimal version of the NCPT Nutrition Diagnosis spec. */
function diagnosisSpec(): any {
  return {
    title: 'Nutrition Diagnosis',
    extract: {
      resource: 'Condition',
      fixedValues: [
        { path: 'Condition.clinicalStatus', valueCodeableConcept: { coding: [{ code: 'active' }] } },
        { path: 'Condition.subject', expression: '%resource.subject' },
        { path: 'Condition.recordedDate', expression: '%resource.authored' }
      ]
    },
    bindings: [
      { title: 'Problem', type: 'Autocomplete', ecl: '< 404684003 |Clinical finding|', definition: 'Condition.code' },
      { title: 'Etiology category', type: 'Select (Multiple)', options: [{ display: 'Access' }, { display: 'Knowledge' }] },
      {
        title: 'Etiology', type: 'Group', repeatable: true, count: 2, definition: 'Condition.extension',
        fixedValues: [{ path: 'Condition.extension.url', valueUri: 'http://hl7.org/fhir/StructureDefinition/condition-dueTo' }],
        bindings: [{ title: 'Nutrition problem', type: 'Autocomplete', ecl: '< 404684003', definition: 'Condition.extension.valueCodeableConcept' }]
      },
      { title: 'Etiology note', type: 'Text box', definition: 'Condition.note.text' },
      { title: 'Signs', type: 'Autocomplete', ecl: '< 404684003', repeatable: true, count: 2, definition: 'Condition.evidence.code' }
    ]
  };
}

describe('SDC keys', () => {
  it('builds row, group cell and slug keys', () => {
    expect(rowKey('Signs', 0)).toBe('Signs');
    expect(rowKey('Signs', 1)).toBe('Signs [2]');
    expect(groupCellKey('Etiology', 0, 'Nutrition problem')).toBe('Etiology [1] / Nutrition problem');
    expect(slugify('Nutrition Diagnosis')).toBe('nutrition-diagnosis');
    expect(slugify(undefined)).toBe('form');
  });
});

describe('buildQuestionnaire', () => {
  it('defaults to observation-based extraction at the root', () => {
    const q = buildQuestionnaire({ title: 'Plain', bindings: [{ title: 'Note', type: 'Text box' }] });
    expect(ext(q, SDC_OBSERVATION_EXTRACT)).toEqual([{ url: SDC_OBSERVATION_EXTRACT, valueBoolean: true }]);
    expect(q.url).toContain('/Questionnaire/plain');
  });

  it('wraps a form-level definition extract in a group with its fixed values', () => {
    const q = buildQuestionnaire(diagnosisSpec());
    expect(q.extension).toBeUndefined();
    expect(q.item.length).toBe(1);
    const wrapper = q.item[0];
    expect(wrapper.type).toBe('group');
    expect(ext(wrapper, SDC_DEFINITION_EXTRACT)[0].extension[0])
      .toEqual({ url: 'definition', valueCanonical: 'http://hl7.org/fhir/StructureDefinition/Condition' });
    expect(ext(wrapper, SDC_DEFINITION_EXTRACT_VALUE).length).toBe(3);
    expect(wrapper.item[0].definition).toBe('http://hl7.org/fhir/StructureDefinition/Condition#Condition.code');
  });

  it('exports fixed values and FHIRPath expressions as definitionExtractValue', () => {
    const [, subject] = ext(buildQuestionnaire(diagnosisSpec()).item[0], SDC_DEFINITION_EXTRACT_VALUE);
    expect(subject.extension).toEqual([
      { url: 'definition', valueUri: 'http://hl7.org/fhir/StructureDefinition/Condition#Condition.subject' },
      { url: 'expression', valueExpression: { language: 'text/fhirpath', expression: '%resource.subject' } }
    ]);
  });

  it('exports uncoded fixed options as answerOption.valueString', () => {
    const category = buildQuestionnaire(diagnosisSpec()).item[0].item[1];
    expect(category.type).toBe('choice');
    expect(category.repeats).toBeTrue();
    expect(category.answerOption).toEqual([{ valueString: 'Access' }, { valueString: 'Knowledge' }]);
    expect(category.answerValueSet).toBeUndefined();
  });

  it('exports a decimal with unit as a quantity item and strips ECL term annotations', () => {
    const q = buildQuestionnaire({
      bindings: [
        { id: 'weight', title: 'Weight', type: 'Decimal', unit: { code: '258683005', display: 'kg' } },
        { title: 'Finding', type: 'Autocomplete', ecl: '< 404684003 |Clinical finding|' }
      ]
    });
    expect(q.item[0].type).toBe('quantity');
    expect(ext(q.item[0], QUESTIONNAIRE_UNIT_OPTION)[0].valueCoding.code).toBe('258683005');
    expect(decodeURIComponent(q.item[1].answerValueSet)).toContain('ecl/< 404684003');
    expect(decodeURIComponent(q.item[1].answerValueSet)).not.toContain('Clinical finding');
  });

  it('reads the numeric value of quantity answers in calculated expressions', () => {
    const q = buildQuestionnaire({
      bindings: [
        { id: 'weight', title: 'Weight', type: 'Decimal', unit: { code: 'kg', display: 'kg' } },
        { id: 'height', title: 'Height', type: 'Decimal' },
        { title: 'BMI', type: 'Calculated', calculatedExpression: '%weight / %height' }
      ]
    });
    const variables = q.item[2].extension.filter((e: any) => e.valueExpression?.name);
    expect(variables.map((v: any) => v.valueExpression.expression)).toEqual([
      "%resource.repeat(item).where(linkId='1').answer.value.value",
      "%resource.repeat(item).where(linkId='2').answer.value"
    ]);
    expect(q.item[2].readOnly).toBeTrue();
  });

  it('turns observation extraction off inside a group that extracts its own resource', () => {
    const q = buildQuestionnaire({
      extract: { observation: true },
      bindings: [{ title: 'Measure', type: 'Group', extract: { resource: 'Observation' }, bindings: [] }]
    });
    expect(ext(q.item[0], SDC_OBSERVATION_EXTRACT)).toEqual([{ url: SDC_OBSERVATION_EXTRACT, valueBoolean: false }]);
  });
});

describe('buildQuestionnaireResponse', () => {
  it('collects repeated rows, multi-select arrays and group rows', () => {
    const qr = buildQuestionnaireResponse(diagnosisSpec(), {
      'Signs': { value: sct('1', 'A') },
      'Signs [2]': { value: sct('2', 'B') },
      'Etiology category': { value: [{ display: 'Access' }, { display: 'Knowledge' }] },
      'Etiology [2] / Nutrition problem': { value: sct('3', 'C') }
    }, { subject: SUBJECT, authored: AUTHORED });

    const items = qr.item[0].item;
    expect(items.find((i: any) => i.text === 'Signs').answer.length).toBe(2);
    expect(items.find((i: any) => i.text === 'Etiology category').answer)
      .toEqual([{ valueString: 'Access' }, { valueString: 'Knowledge' }]);
    const etiology = items.filter((i: any) => i.text === 'Etiology');
    expect(etiology.length).toBe(1); // the empty first row is skipped
    expect(etiology[0].item[0].answer[0].valueCoding.code).toBe('3');
    expect(qr.subject).toEqual(SUBJECT);
  });

  it('has no items when nothing was entered', () => {
    expect(buildQuestionnaireResponse(diagnosisSpec(), {}).item).toEqual([]);
  });

  it('converts captured values to answer types', () => {
    const quantity = { type: 'Decimal', unit: { code: 'kg', display: 'kg' } };
    expect(toAnswer(quantity, '70')).toEqual({ valueQuantity: { value: 70, unit: 'kg', system: SCT, code: 'kg' } });
    expect(toAnswer({ type: 'Decimal' }, '1.5')).toEqual({ valueDecimal: 1.5 });
    expect(toAnswer({ type: 'Integer' }, '3')).toEqual({ valueInteger: 3 });
    expect(toAnswer({ type: 'Decimal' }, 'abc')).toBeNull();
    expect(toAnswer({ type: 'Text box' }, '  ')).toBeNull();
    expect(toAnswer({ type: 'Autocomplete' }, { code: '', display: '' })).toBeNull();
    expect(toAnswer({ type: 'Autocomplete' }, { code: '1', display: 'A' })).toEqual({ valueCoding: sct('1', 'A') });
  });
});

describe('extractBundle', () => {
  it('extracts one Condition with dueTo extensions, evidence and note', () => {
    const { bundle, resources } = run(diagnosisSpec(), {
      'Problem': { value: sct('10', 'Excessive energy intake') },
      'Etiology [1] / Nutrition problem': { value: sct('20', 'Problem B') },
      'Etiology [2] / Nutrition problem': { value: sct('21', 'Problem C') },
      'Etiology note': { value: 'Knowledge deficit' },
      'Signs': { value: sct('30', 'Sign 1') },
      'Signs [2]': { value: sct('31', 'Sign 2') }
    });

    expect(bundle.type).toBe('transaction');
    expect(bundle.entry[0].request).toEqual({ method: 'POST', url: 'Condition' });
    expect(bundle.entry[0].fullUrl).toMatch(/^urn:uuid:/);
    expect(resources.length).toBe(1);
    const condition = resources[0];
    expect(condition.code).toEqual({ coding: [sct('10', 'Excessive energy intake')] });
    expect(condition.clinicalStatus).toEqual({ coding: [{ code: 'active' }] });
    expect(condition.subject).toEqual(SUBJECT);
    expect(condition.recordedDate).toBe(AUTHORED);
    expect(condition.extension).toEqual([
      { url: 'http://hl7.org/fhir/StructureDefinition/condition-dueTo', valueCodeableConcept: { coding: [sct('20', 'Problem B')] } },
      { url: 'http://hl7.org/fhir/StructureDefinition/condition-dueTo', valueCodeableConcept: { coding: [sct('21', 'Problem C')] } }
    ]);
    expect(condition.evidence).toEqual([{ code: [{ coding: [sct('30', 'Sign 1')] }, { coding: [sct('31', 'Sign 2')] }] }]);
    expect(condition.note).toEqual([{ text: 'Knowledge deficit' }]);
  });

  it('does not extract items outside any extraction rule', () => {
    const { resources } = run(diagnosisSpec(), {
      'Problem': { value: sct('10', 'P') },
      'Etiology category': { value: [{ display: 'Access' }] }
    });
    expect(resources.length).toBe(1);
    expect(JSON.stringify(resources[0])).not.toContain('Access');
  });

  it('extracts nothing from an empty form with a group-level definition extract', () => {
    expect(run(diagnosisSpec(), {}).resources).toEqual([]);
  });

  it('always extracts a root-level definition extract', () => {
    const questionnaire = {
      resourceType: 'Questionnaire',
      extension: [{ url: SDC_DEFINITION_EXTRACT, extension: [{ url: 'definition', valueCanonical: 'http://hl7.org/fhir/StructureDefinition/Patient' }] }],
      item: []
    };
    const bundle = extractBundle(questionnaire, { resourceType: 'QuestionnaireResponse', item: [] });
    expect(bundle.entry.map((e: any) => e.resource)).toEqual([{ resourceType: 'Patient' }]);
  });

  it('extracts one resource per row of a repeating group', () => {
    const spec = {
      title: 'Intervention',
      bindings: [{
        title: 'Intervention', type: 'Group', repeatable: true, count: 2,
        extract: { resource: 'ServiceRequest', fixedValues: [{ path: 'ServiceRequest.intent', valueCode: 'plan' }] },
        bindings: [
          { title: 'Type', type: 'Autocomplete', ecl: '< 71388002', definition: 'ServiceRequest.code' },
          { title: 'Frequency', type: 'Select (Single)', ecl: '< 307438009', definition: 'ServiceRequest.occurrenceTiming.code' },
          { title: 'Comments', type: 'Text box', definition: 'ServiceRequest.note.text' }
        ]
      }]
    };
    const { resources } = run(spec, {
      'Intervention [1] / Type': { value: sct('40', 'Education') },
      'Intervention [1] / Frequency': { value: sct('41', 'Once daily') },
      'Intervention [1] / Comments': { value: 'Low sugar' },
      'Intervention [2] / Type': { value: sct('42', 'Counseling') }
    });
    expect(resources.length).toBe(2);
    expect(resources[0]).toEqual({
      resourceType: 'ServiceRequest',
      intent: 'plan',
      code: { coding: [sct('40', 'Education')] },
      occurrenceTiming: { code: { coding: [sct('41', 'Once daily')] } },
      note: [{ text: 'Low sugar' }]
    });
    expect(resources[1].code.coding[0].code).toBe('42');
    expect(resources[1].note).toBeUndefined();
  });

  it('merges a value and a unit into one Quantity', () => {
    const spec = {
      bindings: [{
        title: 'Measurement', type: 'Group', extract: { resource: 'Observation' },
        bindings: [
          { title: 'What', type: 'Select (Single)', ecl: '< 248326004', definition: 'Observation.code' },
          { title: 'Value', type: 'Decimal', definition: 'Observation.valueQuantity.value' },
          { title: 'Unit', type: 'Select (Single)', ecl: '258672001', definition: 'Observation.valueQuantity' }
        ]
      }]
    };
    const { resources } = run(spec, {
      'Measurement [1] / What': { value: sct('276361009', 'Waist circumference') },
      'Measurement [1] / Value': { value: '90' },
      'Measurement [1] / Unit': { value: sct('258672001', 'cm') }
    });
    expect(resources[0].valueQuantity).toEqual({ value: 90, unit: 'cm', system: SCT, code: '258672001' });
  });

  describe('observation-based', () => {
    const spec = {
      bindings: [
        { title: 'Weight', type: 'Decimal', code: { code: '27113001', display: 'Body weight' }, unit: { code: '258683005', display: 'kg' } },
        { title: 'BMI', type: 'Calculated', code: { code: '60621009', display: 'Body mass index' }, unit: { code: '258896009', display: 'kg/m2' } },
        { title: 'Intake', type: 'Autocomplete', ecl: '< 1', repeatable: true, count: 2, code: { code: '225388007', display: 'Intake' } },
        { title: 'No code', type: 'Text box' }
      ]
    };

    it('creates one Observation per coded answer with subject and effective time', () => {
      const { resources } = run(spec, {
        'Weight': { value: '70' },
        'Intake': { value: sct('1', 'A') },
        'Intake [2]': { value: sct('2', 'B') },
        'No code': { value: 'not extracted' }
      });
      expect(resources.length).toBe(3);
      expect(resources[0]).toEqual(jasmine.objectContaining({
        resourceType: 'Observation',
        status: 'final',
        code: { coding: [sct('27113001', 'Body weight')] },
        subject: SUBJECT,
        effectiveDateTime: AUTHORED,
        valueQuantity: { value: 70, unit: 'kg', system: SCT, code: '258683005' }
      }));
      expect(resources[1].valueCodeableConcept).toEqual({ coding: [sct('1', 'A')] });
    });

    it('casts decimal answers to a Quantity with the item unit', () => {
      const { resources } = run(spec, { 'BMI': { value: 22.9 } });
      expect(resources[0].valueQuantity).toEqual({ value: 22.9, unit: 'kg/m2', system: SCT, code: '258896009' });
      expect(resources[0].valueDecimal).toBeUndefined();
    });
  });
});
