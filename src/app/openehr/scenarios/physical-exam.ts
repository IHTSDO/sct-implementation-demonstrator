// Teaching example by Anne Højen (github.com/aHoejen/snomed-in-openehr, Apache-2.0).
// Texts live in assets/i18n/openehr under `scenarios.physicalExam`.
import { observation, element, coded, text, cluster, SCT, coding } from '../../shared/openehr/rm-builders';
import { JsonObject } from '../../shared/openehr/json-links';
import { Scenario, ScenarioItem } from './scenario.model';

const T = '2026-11-18T10:15:00+01:00';
const EXAM = 'openEHR-EHR-OBSERVATION.exam.v1';
const FINDINGS = 'openEHR-EHR-CLUSTER.exam.v2';
const CHEST = 'Chest examination';
const ABDO = 'Abdominal examination';

const DESCRIPTION = 'Alert, mildly short of breath at rest. Temperature taken separately.';
const INTERPRETATION = 'Findings consistent with a right lower lobe chest infection';
const CHEST_TEXT = 'Fine inspiratory crackles at the right base. Air entry otherwise normal, no wheeze.';
const ABDO_TEXT = 'Soft, non-tender. No masses, no organomegaly.';

const exam = observation({
  archetypeId: EXAM, name: 'Physical examination findings', link: ['exam', 'category'], subjectLink: 'subject',
  historyId: 'at0001', historyName: 'Event Series', eventId: 'at0002', eventName: 'Any event', time: T,
  dataId: 'at0003', dataName: 'Tree',
  data: [
    element('at0004', 'Description', text(DESCRIPTION), 'description'),
    cluster(FINDINGS, CHEST, [
      element('at0001', 'System or structure examined', coded('Lung structure', 'SNOMED-CT', '39607008'), 'chest-site'),
      element('at0003', 'Clinical description', text(CHEST_TEXT), 'chest-text'),
      element('at0006', 'Clinical interpretation', coded('Respiratory crackles', 'SNOMED-CT', '48409008'), 'chest-finding'),
    ]),
    cluster(FINDINGS, ABDO, [
      element('at0001', 'System or structure examined', coded('Abdomen', 'SNOMED-CT', '818983003'), 'abdo-site'),
      element('at0003', 'Clinical description', text(ABDO_TEXT), 'abdo-text'),
      element('at0006', 'Clinical interpretation', coded('Abdomen examined - no abnormality detected', 'SNOMED-CT', '163133003'), 'abdo-finding'),
    ]),
    element('at0006', 'Interpretation', text(INTERPRETATION), 'interpretation'),
  ],
});

const openehr: JsonObject = {
  _type: 'COMPOSITION',
  name: text('Physical examination'),
  archetype_node_id: 'openEHR-EHR-COMPOSITION.encounter.v1',
  archetype_details: { template_id: { value: 'Physical examination' } },
  context: { start_time: { _type: 'DV_DATE_TIME', value: T } },
  content: [exam],
};

const EXAM_CATEGORY = { coding: [coding('http://terminology.hl7.org/CodeSystem/observation-category', 'exam', 'Exam')], _link: 'category' };
const EXAM_CODE = { coding: [coding(SCT, '5880005', 'Physical examination procedure')], _link: 'exam' };
const PATIENT = { reference: 'Patient/example', _link: 'subject' };
const url = (n: number) => `urn:uuid:4b0e8f6a-2c1d-4e57-9a3b-00000000000${n}`;

const finding = (
  n: number, site: JsonObject, siteLink: string, value: JsonObject, valueLink: string, note: string, noteLink: string,
): JsonObject => ({
  fullUrl: url(n),
  resource: {
    resourceType: 'Observation',
    status: 'final',
    category: [EXAM_CATEGORY],
    code: EXAM_CODE,
    subject: PATIENT,
    effectiveDateTime: T,
    bodySite: { coding: [site], _link: siteLink },
    valueCodeableConcept: { coding: [value], _link: valueLink },
    note: [{ text: note, _link: noteLink }],
  },
});

const fhir: JsonObject = {
  resourceType: 'Bundle',
  type: 'collection',
  entry: [
    {
      fullUrl: url(1),
      resource: {
        resourceType: 'Observation',
        status: 'final',
        category: [EXAM_CATEGORY],
        code: EXAM_CODE,
        subject: PATIENT,
        effectiveDateTime: T,
        note: [
          { text: DESCRIPTION, _link: 'description' },
          { text: INTERPRETATION, _link: 'interpretation' },
        ],
        hasMember: [{ reference: url(2) }, { reference: url(3) }],
      },
    },
    finding(2, coding(SCT, '39607008', 'Lung structure'), 'chest-site', coding(SCT, '48409008', 'Respiratory crackles'), 'chest-finding', CHEST_TEXT, 'chest-text'),
    finding(3, coding(SCT, '818983003', 'Abdomen'), 'abdo-site', coding(SCT, '163133003', 'Abdomen examined - no abnormality detected'), 'abdo-finding', ABDO_TEXT, 'abdo-text'),
  ],
};

const items: ScenarioItem[] = [
  {
    id: 'exam', key: 'exam', label: 'Physical examination (the whole observation)', translateLabel: true, hasNote: true,
    openehr: { archetype: EXAM, path: '/' },
    value: 'OBSERVATION exam.v1',
    terms: [
      { system: 'SNOMED CT', code: '5880005', display: 'Physical examination procedure', source: 'mapping' },
    ],
    fhir: 'Observation.code (all three Observations)', how: 'mapped',
    fhirBinding: { strength: 'example', url: 'https://hl7.org/fhir/R4/valueset-observation-codes.html' },
  },
  {
    id: 'category', key: 'category', label: 'Kind of observation', translateLabel: true, hasNote: true,
    openehr: { archetype: EXAM, path: '/' },
    value: 'follows from the archetype: OBSERVATION exam.v1',
    terms: [
      { system: 'FHIR', code: 'exam', display: 'observation-category', source: 'fhirCode' },
    ],
    fhir: 'Observation.category', how: 'context',
    fhirBinding: { strength: 'preferred', url: 'https://hl7.org/fhir/R4/valueset-observation-category.html' },
  },
  {
    id: 'description', key: 'description', label: 'Description', hasNote: true,
    openehr: { archetype: EXAM, path: '/data[at0001]/events[at0002]/data[at0003]/items[at0004]' },
    value: '“Alert, mildly short of breath at rest. Temperature taken separately.”',
    terms: [],
    fhir: 'Observation.note[0]', how: 'text',
    fhirBinding: { strength: 'none', url: 'https://hl7.org/fhir/R4/datatypes.html#Annotation' },
  },
  {
    id: 'interpretation', key: 'interpretation', label: 'Interpretation', hasNote: true,
    openehr: { archetype: EXAM, path: '/data[at0001]/events[at0002]/data[at0003]/items[at0006]' },
    value: '“Findings consistent with a right lower lobe chest infection”',
    terms: [],
    fhir: 'Observation.note[1]', how: 'text',
    fhirBinding: { strength: 'none', url: 'https://hl7.org/fhir/R4/datatypes.html#Annotation' },
  },
  {
    id: 'chest-site', key: 'chestSite', label: 'System or structure examined', hasNote: true,
    openehr: { archetype: FINDINGS, instance: 'Chest examination', path: '/items[at0001]' },
    value: 'Lung structure',
    terms: [
      { system: 'SNOMED CT', code: '39607008', display: 'Lung structure', source: 'recorded' },
    ],
    fhir: 'Observation.bodySite', how: 'coded',
    fhirBinding: { strength: 'example', url: 'https://hl7.org/fhir/R4/valueset-body-site.html' },
  },
  {
    id: 'chest-text', key: 'chestText', label: 'Clinical description', hasNote: true,
    openehr: { archetype: FINDINGS, instance: 'Chest examination', path: '/items[at0003]' },
    value: '“Fine inspiratory crackles at the right base. Air entry otherwise normal, no wheeze.”',
    terms: [],
    fhir: 'Observation.note', how: 'text',
    fhirBinding: { strength: 'none', url: 'https://hl7.org/fhir/R4/datatypes.html#Annotation' },
  },
  {
    id: 'chest-finding', key: 'chestFinding', label: 'Clinical interpretation', hasNote: true,
    openehr: { archetype: FINDINGS, instance: 'Chest examination', path: '/items[at0006]' },
    value: 'Respiratory crackles',
    terms: [
      { system: 'SNOMED CT', code: '48409008', display: 'Respiratory crackles', source: 'recorded' },
    ],
    fhir: 'Observation.valueCodeableConcept', how: 'coded',
    fhirBinding: { strength: 'none', url: 'https://hl7.org/fhir/R4/observation-definitions.html#Observation.value_x_' },
  },
  {
    id: 'abdo-site', key: 'abdoSite', label: 'System or structure examined', hasNote: true,
    openehr: { archetype: FINDINGS, instance: 'Abdominal examination', path: '/items[at0001]' },
    value: 'Abdomen',
    terms: [
      { system: 'SNOMED CT', code: '818983003', display: 'Abdomen', source: 'recorded' },
    ],
    fhir: 'Observation.bodySite', how: 'coded',
    fhirBinding: { strength: 'example', url: 'https://hl7.org/fhir/R4/valueset-body-site.html' },
  },
  {
    id: 'abdo-text', key: 'abdoText', label: 'Clinical description',
    openehr: { archetype: FINDINGS, instance: 'Abdominal examination', path: '/items[at0003]' },
    value: '“Soft, non-tender. No masses, no organomegaly.”',
    terms: [],
    fhir: 'Observation.note', how: 'text',
    fhirBinding: { strength: 'none', url: 'https://hl7.org/fhir/R4/datatypes.html#Annotation' },
  },
  {
    id: 'abdo-finding', key: 'abdoFinding', label: 'Clinical interpretation', hasNote: true,
    openehr: { archetype: FINDINGS, instance: 'Abdominal examination', path: '/items[at0006]' },
    value: 'Abdomen examined - no abnormality detected',
    terms: [
      { system: 'SNOMED CT', code: '163133003', display: 'Abdomen examined - no abnormality detected', source: 'recorded' },
    ],
    fhir: 'Observation.valueCodeableConcept', how: 'coded',
    fhirBinding: { strength: 'none', url: 'https://hl7.org/fhir/R4/observation-definitions.html#Observation.value_x_' },
  },
  {
    id: 'subject', key: 'subject', label: 'The patient', translateLabel: true, hasNote: true,
    openehr: { archetype: EXAM, path: null, rm: 'OBSERVATION.subject (PARTY_SELF)' },
    value: 'PARTY_SELF: the owner of this EHR',
    terms: [],
    fhir: 'Observation.subject', how: 'context',
    fhirBinding: { strength: 'none' },
  },
];

export const PHYSICAL_EXAM: Scenario = {
  id: 'physical-exam',
  key: 'physicalExam',
  number: 4,
  icon: 'accessibility_new',
  templateId: 'physical-examination',
  archetypeCount: 3,
  openehr,
  fhir,
  items,
  points: 5,
  sources: [
    { role: 'template' },
    { role: 'archetypes', url: 'https://ckm.openehr.org/ckm/archetypes/1013.1.6153' },
    { role: 'specifications', url: 'https://specifications.openehr.org/releases/RM/latest/ehr.html' },
    { role: 'fhir', url: 'https://hl7.org/fhir/R4/observation.html' },
    { role: 'snomed', url: 'https://www.snomed.org/get-snomed' },
    { role: 'mapping' },
  ],
};
