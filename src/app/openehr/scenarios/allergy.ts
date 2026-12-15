// Teaching example by Anne Højen (github.com/aHoejen/snomed-in-openehr, Apache-2.0).
// Texts live in assets/i18n/openehr under `scenarios.allergy`.
import { evaluation, element, coded, dateTime, text, cluster, SCT, coding } from '../../shared/openehr/rm-builders';
import { JsonObject } from '../../shared/openehr/json-links';
import { Scenario, ScenarioItem } from './scenario.model';

const ARR = 'openEHR-EHR-EVALUATION.adverse_reaction_risk.v2';
const EVENT = 'openEHR-EHR-CLUSTER.adverse_reaction_event.v1';
const SECTION = 'openEHR-EHR-SECTION.adhoc.v1';

const openehr: JsonObject = {
  _type: 'SECTION',
  name: text('IPS Allergies and Intolerances'),
  archetype_node_id: SECTION,
  archetype_details: { template_id: { value: 'IPS Allergies and Intolerances' } },
  items: [
    evaluation({
      archetypeId: ARR, name: 'Adverse reaction risk',
      dataId: 'at0001', dataName: 'Tree',
      data: [
        element('at0002', 'Substance', coded('Penicillin', 'SNOMED-CT', '764146007'), 'substance'),
        element('at0130', 'Active/inactive status', coded('Active', 'local', 'at0131'), 'status'),
        element('at0063', 'Verification status', coded('Confirmed', 'local', 'at0065'), 'verification'),
        element('at0101', 'Criticality', coded('High', 'local', 'at0103'), 'criticality'),
        element('at0120', 'Category', text('Medication'), 'category'),
        cluster(EVENT, 'Adverse reaction event', [
          element('at0006', 'Manifestation', coded('Urticaria', 'SNOMED-CT', '126485001'), 'manifestation'),
          element('at0008', 'Onset of reaction', dateTime('2021-06-02'), 'reaction-onset'),
          element('at0010', 'Severity of reaction', coded('Moderate', 'local', 'at0012'), 'reaction-severity'),
          element('at0017', 'Route of exposure', text('Oral'), 'route'),
        ], 'reaction'),
      ],
    }),
  ],
};

const fhir: JsonObject = {
  resourceType: 'AllergyIntolerance',
  id: 'penicillin',
  meta: { profile: ['http://hl7.org/fhir/uv/ips/StructureDefinition/AllergyIntolerance-uv-ips'] },
  clinicalStatus: { coding: [coding('http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical', 'active', 'Active')], _link: 'status' },
  verificationStatus: { coding: [coding('http://terminology.hl7.org/CodeSystem/allergyintolerance-verification', 'confirmed', 'Confirmed')], _link: 'verification' },
  category: ['medication'],
  criticality: 'high',
  code: { coding: [coding(SCT, '764146007', 'Penicillin')], text: 'Penicillin', _link: 'substance' },
  patient: { reference: 'Patient/example' },
  reaction: [
    {
      manifestation: [{ coding: [coding(SCT, '126485001', 'Urticaria')], _link: 'manifestation' }],
      onset: '2021-06-02',
      severity: 'moderate',
      exposureRoute: { text: 'Oral', _link: 'route' },
      _link: 'reaction',
    },
  ],
};

const items: ScenarioItem[] = [
  {
    id: 'substance', key: 'substance', label: 'Substance', hasNote: true,
    openehr: { archetype: ARR, path: '/data[at0001]/items[at0002]' },
    value: 'Penicillin',
    terms: [
      { system: 'SNOMED CT', code: '764146007', display: 'Penicillin', source: 'recorded' },
    ],
    fhir: 'AllergyIntolerance.code', how: 'coded',
    fhirBinding: { strength: 'preferred', url: 'https://hl7.org/fhir/uv/ips/StructureDefinition-AllergyIntolerance-uv-ips.html' },
  },
  {
    id: 'status', key: 'status', label: 'Active/inactive status',
    openehr: { archetype: ARR, path: '/data[at0001]/items[at0130]', localCode: 'at0131' },
    value: 'Active',
    terms: [
      { system: 'FHIR', code: 'active', display: 'allergyintolerance-clinical', source: 'fhirCode' },
    ],
    fhir: 'AllergyIntolerance.clinicalStatus', how: 'fhir-code',
    fhirBinding: { strength: 'required', url: 'https://hl7.org/fhir/R4/valueset-allergyintolerance-clinical.html' },
  },
  {
    id: 'verification', key: 'verification', label: 'Verification status',
    openehr: { archetype: ARR, path: '/data[at0001]/items[at0063]', localCode: 'at0065' },
    value: 'Confirmed',
    terms: [
      { system: 'FHIR', code: 'confirmed', display: 'allergyintolerance-verification', source: 'fhirCode' },
    ],
    fhir: 'AllergyIntolerance.verificationStatus', how: 'fhir-code',
    fhirBinding: { strength: 'required', url: 'https://hl7.org/fhir/R4/valueset-allergyintolerance-verification.html' },
  },
  {
    id: 'criticality', key: 'criticality', label: 'Criticality', hasNote: true,
    openehr: { archetype: ARR, path: '/data[at0001]/items[at0101]', localCode: 'at0103' },
    value: 'High',
    terms: [
      { system: 'FHIR', code: 'high', display: 'allergy-intolerance-criticality', source: 'fhirCode' },
    ],
    fhir: 'AllergyIntolerance.criticality', fhirPointers: ['/criticality'], how: 'fhir-code',
    fhirBinding: { strength: 'required', url: 'https://hl7.org/fhir/R4/valueset-allergy-intolerance-criticality.html' },
  },
  {
    id: 'category', key: 'category', label: 'Category', hasNote: true,
    openehr: { archetype: ARR, path: '/data[at0001]/items[at0120]' },
    value: '“Medication”',
    terms: [
      { system: 'FHIR', code: 'medication', display: 'allergy-intolerance-category', source: 'fhirCode' },
    ],
    fhir: 'AllergyIntolerance.category', fhirPointers: ['/category'], how: 'text',
    fhirBinding: { strength: 'required', url: 'https://hl7.org/fhir/R4/valueset-allergy-intolerance-category.html' },
  },
  {
    id: 'reaction', key: 'reaction', label: 'Adverse reaction event', hasNote: true,
    openehr: { archetype: EVENT, path: '/' },
    value: 'CLUSTER adverse_reaction_event.v1',
    terms: [],
    fhir: 'AllergyIntolerance.reaction[0]', how: 'direct',
    fhirBinding: { strength: 'none' },
  },
  {
    id: 'manifestation', key: 'manifestation', label: 'Manifestation',
    openehr: { archetype: EVENT, path: '/items[at0006]' },
    value: 'Urticaria',
    terms: [
      { system: 'SNOMED CT', code: '126485001', display: 'Urticaria', source: 'recorded' },
    ],
    fhir: 'AllergyIntolerance.reaction.manifestation', how: 'coded',
    fhirBinding: { strength: 'preferred', url: 'https://hl7.org/fhir/uv/ips/StructureDefinition-AllergyIntolerance-uv-ips.html' },
  },
  {
    id: 'reaction-onset', key: 'reactionOnset', label: 'Onset of reaction',
    openehr: { archetype: EVENT, path: '/items[at0008]' },
    value: '2021-06-02',
    terms: [],
    fhir: 'AllergyIntolerance.reaction.onset', fhirPointers: ['/reaction/0/onset'], how: 'direct',
    fhirBinding: { strength: 'none' },
  },
  {
    id: 'reaction-severity', key: 'reactionSeverity', label: 'Severity of reaction', hasNote: true,
    openehr: { archetype: EVENT, path: '/items[at0010]', localCode: 'at0012' },
    value: 'Moderate',
    terms: [
      { system: 'FHIR', code: 'moderate', display: 'reaction-event-severity', source: 'fhirCode' },
    ],
    fhir: 'AllergyIntolerance.reaction.severity', fhirPointers: ['/reaction/0/severity'], how: 'fhir-code',
    fhirBinding: { strength: 'required', url: 'https://hl7.org/fhir/R4/valueset-reaction-event-severity.html' },
  },
  {
    id: 'route', key: 'route', label: 'Route of exposure', hasNote: true,
    openehr: { archetype: EVENT, path: '/items[at0017]' },
    value: '“Oral”',
    terms: [
      { system: 'SNOMED CT', code: '26643006', display: 'Oral route', source: 'possible' },
    ],
    fhir: 'AllergyIntolerance.reaction.exposureRoute', how: 'text',
    fhirBinding: { strength: 'example', url: 'https://hl7.org/fhir/R4/valueset-route-codes.html' },
  },
];

export const ALLERGY: Scenario = {
  id: 'allergy',
  key: 'allergy',
  number: 3,
  icon: 'allergy',
  templateId: 'ips-allergies-and-intolerances',
  archetypeCount: 4,
  openehr,
  fhir,
  items,
  points: 4,
  sources: [
    { role: 'template', url: 'https://ckm.openehr.org/ckm/templates/1013.26.1365' },
    { role: 'archetypes', url: 'https://ckm.openehr.org/ckm/' },
    { role: 'specifications', url: 'https://specifications.openehr.org/releases/RM/latest/ehr.html' },
    { role: 'fhir', url: 'https://hl7.org/fhir/uv/ips/StructureDefinition-AllergyIntolerance-uv-ips.html' },
    { role: 'snomed', url: 'https://www.snomed.org/get-snomed' },
    { role: 'mapping' },
  ],
};
