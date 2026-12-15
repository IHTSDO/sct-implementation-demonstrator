// Teaching example by Anne Højen (github.com/aHoejen/snomed-in-openehr, Apache-2.0).
// Texts live in assets/i18n/openehr under `scenarios.diagnosis`.
import { evaluation, element, coded, dateTime, text, cluster, SCT, coding } from '../../shared/openehr/rm-builders';
import { JsonObject } from '../../shared/openehr/json-links';
import { Scenario, ScenarioItem } from './scenario.model';

const PD = 'openEHR-EHR-EVALUATION.problem_diagnosis.v1';
const QUAL = 'openEHR-EHR-CLUSTER.problem_qualifier.v2';
const SECTION = 'openEHR-EHR-SECTION.adhoc.v1';

const openehr: JsonObject = {
  _type: 'SECTION',
  name: text('IPS Problem List'),
  archetype_node_id: SECTION,
  archetype_details: { template_id: { value: 'IPS Problem List' } },
  _link: 'section',
  items: [
    evaluation({
      archetypeId: PD, name: 'Problem/Diagnosis', subjectLink: 'subject',
      dataId: 'at0001', dataName: 'structure',
      data: [
        element('at0002', 'Problem/Diagnosis name', coded('Essential hypertension', 'SNOMED-CT', '59621000'), 'name'),
        element('at0077', 'Date/time of onset', dateTime('2019-03-14'), 'onset'),
        element('at0005', 'Severity', coded('Moderate', 'local', 'at0048'), 'severity'),
        cluster(QUAL, 'Problem/Diagnosis qualifier', [
          element('at0003', 'Active/Inactive?', coded('Active', 'local', 'at0026'), 'active'),
        ]),
        element('at0073', 'Diagnostic certainty', coded('Confirmed', 'local', 'at0076'), 'certainty'),
      ],
    }),
  ],
};

const fhir: JsonObject = {
  resourceType: 'Condition',
  id: 'hypertension',
  meta: { profile: ['http://hl7.org/fhir/uv/ips/StructureDefinition/Condition-uv-ips'] },
  clinicalStatus: { coding: [coding('http://terminology.hl7.org/CodeSystem/condition-clinical', 'active', 'Active')], _link: 'active' },
  verificationStatus: { coding: [coding('http://terminology.hl7.org/CodeSystem/condition-ver-status', 'confirmed', 'Confirmed')], _link: 'certainty' },
  category: [{ coding: [coding('http://terminology.hl7.org/CodeSystem/condition-category', 'problem-list-item', 'Problem List Item')], _link: 'section' }],
  severity: { coding: [coding(SCT, '6736007', 'Moderate')], _link: 'severity' },
  code: { coding: [coding(SCT, '59621000', 'Essential hypertension')], text: 'Essential hypertension', _link: 'name' },
  subject: { reference: 'Patient/example', _link: 'subject' },
  onsetDateTime: '2019-03-14',
};

const items: ScenarioItem[] = [
  {
    id: 'name', key: 'name', label: 'Problem/Diagnosis name', hasNote: true,
    openehr: { archetype: PD, path: '/data[at0001]/items[at0002]' },
    value: 'Essential hypertension',
    terms: [
      { system: 'SNOMED CT', code: '59621000', display: 'Essential hypertension', source: 'recorded' },
    ],
    fhir: 'Condition.code', how: 'coded',
    fhirBinding: { strength: 'preferred', url: 'https://hl7.org/fhir/uv/ips/StructureDefinition-Condition-uv-ips.html' },
  },
  {
    id: 'onset', key: 'onset', label: 'Date/time of onset',
    openehr: { archetype: PD, path: '/data[at0001]/items[at0077]' },
    value: '2019-03-14',
    terms: [],
    fhir: 'Condition.onsetDateTime', fhirPointers: ['/onsetDateTime'], how: 'direct',
    fhirBinding: { strength: 'none' },
  },
  {
    id: 'severity', key: 'severity', label: 'Severity', hasNote: true,
    openehr: { archetype: PD, path: '/data[at0001]/items[at0005]', localCode: 'at0048' },
    value: 'Moderate',
    terms: [
      { system: 'SNOMED CT', code: '6736007', display: 'Moderate', source: 'mapping' },
    ],
    fhir: 'Condition.severity', how: 'mapped',
    fhirBinding: { strength: 'preferred', url: 'https://hl7.org/fhir/R4/valueset-condition-severity.html' },
  },
  {
    id: 'active', key: 'active', label: 'Active/Inactive?', hasNote: true,
    openehr: { archetype: QUAL, path: '/items[at0003]', localCode: 'at0026' },
    value: 'Active',
    terms: [
      { system: 'FHIR', code: 'active', display: 'condition-clinical', source: 'fhirCode' },
    ],
    fhir: 'Condition.clinicalStatus', how: 'fhir-code',
    fhirBinding: { strength: 'required', url: 'https://hl7.org/fhir/R4/valueset-condition-clinical.html' },
  },
  {
    id: 'certainty', key: 'certainty', label: 'Diagnostic certainty', hasNote: true,
    openehr: { archetype: PD, path: '/data[at0001]/items[at0073]', localCode: 'at0076' },
    value: 'Confirmed',
    terms: [
      { system: 'FHIR', code: 'confirmed', display: 'condition-ver-status', source: 'fhirCode' },
    ],
    fhir: 'Condition.verificationStatus', how: 'fhir-code',
    fhirBinding: { strength: 'required', url: 'https://hl7.org/fhir/R4/valueset-condition-ver-status.html' },
  },
  {
    id: 'section', key: 'section', label: 'Which list it is on', translateLabel: true, hasNote: true,
    openehr: { archetype: SECTION, path: '/' },
    value: 'SECTION \'IPS Problem List\'',
    terms: [
      { system: 'FHIR', code: 'problem-list-item', display: 'condition-category', source: 'fhirCode' },
    ],
    fhir: 'Condition.category', how: 'context',
    fhirBinding: { strength: 'extensible', url: 'https://hl7.org/fhir/R4/valueset-condition-category.html' },
  },
  {
    id: 'subject', key: 'subject', label: 'The patient', translateLabel: true, hasNote: true,
    openehr: { archetype: PD, path: null, rm: 'EVALUATION.subject (PARTY_SELF)' },
    value: 'PARTY_SELF: the owner of this EHR',
    terms: [],
    fhir: 'Condition.subject', how: 'context',
    fhirBinding: { strength: 'none' },
  },
];

export const DIAGNOSIS: Scenario = {
  id: 'diagnosis',
  key: 'diagnosis',
  number: 2,
  icon: 'stethoscope',
  templateId: 'ips-problem-list',
  archetypeCount: 6,
  openehr,
  fhir,
  items,
  points: 4,
  sources: [
    { role: 'template', url: 'https://ckm.openehr.org/ckm/templates/1013.26.1363' },
    { role: 'archetypes', url: 'https://ckm.openehr.org/ckm/' },
    { role: 'specifications', url: 'https://specifications.openehr.org/releases/RM/latest/ehr.html' },
    { role: 'fhir', url: 'https://hl7.org/fhir/uv/ips/StructureDefinition-Condition-uv-ips.html' },
    { role: 'snomed', url: 'https://www.snomed.org/get-snomed' },
    { role: 'mapping' },
  ],
};
