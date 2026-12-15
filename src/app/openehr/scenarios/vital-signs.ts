// Teaching example by Anne Højen (github.com/aHoejen/snomed-in-openehr, Apache-2.0).
// Texts live in assets/i18n/openehr under `scenarios.vitalSigns`.
import {
  observation, element, coded, quantity, proportion, text,
  SCT, LOINC, coding, fhirQuantity, VITAL_SIGNS_CATEGORY,
} from '../../shared/openehr/rm-builders';
import { JsonObject } from '../../shared/openehr/json-links';
import { Scenario, ScenarioItem } from './scenario.model';

const T = '2026-11-18T09:30:00+01:00';
const PATIENT = { reference: 'Patient/example' };
const BP = 'openEHR-EHR-OBSERVATION.blood_pressure.v2';
const PULSE = 'openEHR-EHR-OBSERVATION.pulse.v2';
const RESP = 'openEHR-EHR-OBSERVATION.respiration.v2';
const TEMP = 'openEHR-EHR-OBSERVATION.body_temperature.v2';
const SPO2 = 'openEHR-EHR-OBSERVATION.pulse_oximetry.v1';

const openehr: JsonObject = {
  _type: 'COMPOSITION',
  name: text('Vital signs monitoring'),
  archetype_node_id: 'openEHR-EHR-COMPOSITION.vital_signs_monitoring.v1',
  archetype_details: { template_id: { value: 'Vital signs monitoring' } },
  context: { start_time: { _type: 'DV_DATE_TIME', value: T } },
  content: [
    observation({
      archetypeId: BP, name: 'Blood pressure', link: 'bp',
      historyId: 'at0001', historyName: 'History', eventId: 'at0006', eventName: 'Any event', time: T,
      dataId: 'at0003', dataName: 'blood pressure',
      data: [
        element('at0004', 'Systolic', quantity(148, 'mm[Hg]'), 'bp-sys'),
        element('at0005', 'Diastolic', quantity(92, 'mm[Hg]'), 'bp-dia'),
      ],
      stateId: 'at0007', stateName: 'state structure',
      state: [element('at0008', 'Position', coded('Sitting', 'local', 'at1001', [['SNOMED-CT', '33586001']]), 'bp-position')],
      protocolId: 'at0011', protocolName: 'Tree',
      protocol: [
        element('at0013', 'Cuff size', coded('Adult', 'local', 'at0017'), 'bp-cuff'),
        element('at0014', 'Location of measurement', coded('Right arm', 'local', 'at0025'), 'bp-site'),
      ],
    }),
    observation({
      archetypeId: PULSE, name: 'Pulse/Heart beat',
      historyId: 'at0002', historyName: 'history', eventId: 'at0003', eventName: 'Any event', time: T,
      dataId: 'at0001', dataName: 'structure',
      data: [element('at0004', 'Rate', quantity(78, '/min'), 'pulse-rate')],
    }),
    observation({
      archetypeId: RESP, name: 'Respiration',
      historyId: 'at0001', historyName: 'history', eventId: 'at0002', eventName: 'Any event', time: T,
      dataId: 'at0003', dataName: 'List',
      data: [element('at0004', 'Rate', quantity(16, '/min'), 'resp-rate')],
    }),
    observation({
      archetypeId: TEMP, name: 'Body temperature',
      historyId: 'at0002', historyName: 'History', eventId: 'at0003', eventName: 'Any event', time: T,
      dataId: 'at0001', dataName: 'Tree',
      data: [element('at0004', 'Temperature', quantity(37.1, 'Cel'), 'temp')],
      protocolId: 'at0020', protocolName: 'Protocol',
      protocol: [element('at0021', 'Location of measurement', coded('Axilla', 'local', 'at0024'), 'temp-site')],
    }),
    observation({
      archetypeId: SPO2, name: 'Pulse oximetry',
      historyId: 'at0001', historyName: 'Event Series', eventId: 'at0002', eventName: 'Any event', time: T,
      dataId: 'at0003', dataName: 'Tree',
      data: [element('at0006', 'SpO₂', proportion(97, 100, 2), 'spo2')],
    }),
  ],
};

const vitals = (profile: string, fhirCode: JsonObject, extra: JsonObject): JsonObject => ({
  resourceType: 'Observation',
  meta: { profile: [`http://hl7.org/fhir/StructureDefinition/${profile}`] },
  status: 'final',
  category: VITAL_SIGNS_CATEGORY,
  code: fhirCode,
  subject: PATIENT,
  effectiveDateTime: T,
  ...extra,
});

const fhir: JsonObject = {
  resourceType: 'Bundle',
  type: 'collection',
  entry: [
    {
      fullUrl: 'urn:uuid:7d1c2a40-0b8a-4f0e-9a7e-000000000001',
      resource: vitals(
        'bp',
        { coding: [coding(LOINC, '85354-9', 'Blood pressure panel with all children optional'), coding(SCT, '364090009', 'Systemic arterial pressure')], _link: 'bp' },
        {
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/observation-bodyPosition',
              valueCodeableConcept: { coding: [coding(SCT, '33586001', 'Sitting position')] },
              _link: 'bp-position',
            },
          ],
          bodySite: { coding: [coding(SCT, '368209003', 'Right upper arm structure')], text: 'Right arm', _link: 'bp-site' },
          component: [
            {
              code: { coding: [coding(LOINC, '8480-6', 'Systolic blood pressure'), coding(SCT, '271649006', 'Systolic blood pressure')] },
              valueQuantity: fhirQuantity(148, 'mmHg', 'mm[Hg]'),
              _link: 'bp-sys',
            },
            {
              code: { coding: [coding(LOINC, '8462-4', 'Diastolic blood pressure'), coding(SCT, '271650006', 'Diastolic blood pressure')] },
              valueQuantity: fhirQuantity(92, 'mmHg', 'mm[Hg]'),
              _link: 'bp-dia',
            },
          ],
        },
      ),
    },
    {
      fullUrl: 'urn:uuid:7d1c2a40-0b8a-4f0e-9a7e-000000000002',
      resource: vitals('heartrate', { coding: [coding(LOINC, '8867-4', 'Heart rate'), coding(SCT, '364075005', 'Heart rate')], _link: 'pulse-rate' }, {
        valueQuantity: { ...fhirQuantity(78, 'beats/minute', '/min'), _link: 'pulse-rate' },
      }),
    },
    {
      fullUrl: 'urn:uuid:7d1c2a40-0b8a-4f0e-9a7e-000000000003',
      resource: vitals('resprate', { coding: [coding(LOINC, '9279-1', 'Respiratory rate'), coding(SCT, '271625008', 'Rate of spontaneous respiration')], _link: 'resp-rate' }, {
        valueQuantity: { ...fhirQuantity(16, 'breaths/minute', '/min'), _link: 'resp-rate' },
      }),
    },
    {
      fullUrl: 'urn:uuid:7d1c2a40-0b8a-4f0e-9a7e-000000000004',
      resource: vitals('bodytemp', { coding: [coding(LOINC, '8310-5', 'Body temperature'), coding(SCT, '386725007', 'Body temperature')], _link: 'temp' }, {
        valueQuantity: { ...fhirQuantity(37.1, 'C', 'Cel'), _link: 'temp' },
        bodySite: { coding: [coding(SCT, '91470000', 'Axillary region structure')], text: 'Axilla', _link: 'temp-site' },
      }),
    },
    {
      fullUrl: 'urn:uuid:7d1c2a40-0b8a-4f0e-9a7e-000000000005',
      resource: vitals(
        'oxygensat',
        {
          coding: [
            coding(LOINC, '2708-6', 'Oxygen saturation in Arterial blood'),
            coding(LOINC, '59408-5', 'Oxygen saturation in Arterial blood by Pulse oximetry'),
            coding(SCT, '431314004', 'Peripheral oxygen saturation'),
          ],
          _link: 'spo2',
        },
        { valueQuantity: { ...fhirQuantity(97, '%'), _link: 'spo2' } },
      ),
    },
  ],
};

const items: ScenarioItem[] = [
  {
    id: 'bp', key: 'bp', label: 'Blood pressure (the whole observation)', translateLabel: true, hasNote: true,
    openehr: { archetype: BP, path: '/' },
    value: 'OBSERVATION blood_pressure.v2',
    terms: [
      { system: 'SNOMED CT', code: '364090009', display: 'Systemic arterial pressure', source: 'archetype' },
      { system: 'LOINC', code: '85354-9', display: 'Blood pressure panel with all children optional', source: 'fhirProfile' },
    ],
    fhir: 'Observation.code', how: 'bound',
    fhirBinding: { strength: 'required-coding', slice: 'Observation.code.coding:BPCode', url: 'https://hl7.org/fhir/R4/bp.html' },
  },
  {
    id: 'bp-sys', key: 'bpSys', label: 'Systolic', hasNote: true,
    openehr: { archetype: BP, path: '/data[at0001]/events[at0006]/data[at0003]/items[at0004]' },
    value: '148 mm[Hg]',
    terms: [
      { system: 'SNOMED CT', code: '271649006', display: 'Systolic blood pressure', source: 'archetype' },
      { system: 'LOINC', code: '8480-6', display: 'Systolic blood pressure', source: 'fhirProfile' },
    ],
    fhir: 'Observation.component[0]', how: 'bound',
    fhirBinding: { strength: 'required-coding', slice: 'Observation.component:SystolicBP.code.coding:SBPCode', url: 'https://hl7.org/fhir/R4/bp.html' },
  },
  {
    id: 'bp-dia', key: 'bpDia', label: 'Diastolic',
    openehr: { archetype: BP, path: '/data[at0001]/events[at0006]/data[at0003]/items[at0005]' },
    value: '92 mm[Hg]',
    terms: [
      { system: 'SNOMED CT', code: '271650006', display: 'Diastolic blood pressure', source: 'archetype' },
      { system: 'LOINC', code: '8462-4', display: 'Diastolic blood pressure', source: 'fhirProfile' },
    ],
    fhir: 'Observation.component[1]', how: 'bound',
    fhirBinding: { strength: 'required-coding', slice: 'Observation.component:DiastolicBP.code.coding:DBPCode', url: 'https://hl7.org/fhir/R4/bp.html' },
  },
  {
    id: 'bp-position', key: 'bpPosition', label: 'Position', hasNote: true,
    openehr: { archetype: BP, path: '/data[at0001]/events[at0006]/state[at0007]/items[at0008]', localCode: 'at1001' },
    value: 'Sitting',
    terms: [
      { system: 'SNOMED CT', code: '33586001', display: 'Sitting position', source: 'mapping' },
    ],
    fhir: 'Observation.extension (bodyPosition)', how: 'mapped',
    fhirBinding: { strength: 'none', url: 'https://hl7.org/fhir/extensions/StructureDefinition-observation-bodyPosition.html' },
  },
  {
    id: 'bp-site', key: 'bpSite', label: 'Location of measurement', hasNote: true,
    openehr: { archetype: BP, path: '/protocol[at0011]/items[at0014]', localCode: 'at0025' },
    value: 'Right arm',
    terms: [
      { system: 'SNOMED CT', code: '368209003', display: 'Right upper arm structure', source: 'mapping' },
    ],
    fhir: 'Observation.bodySite', how: 'mapped',
    fhirBinding: { strength: 'example', url: 'https://hl7.org/fhir/R4/valueset-body-site.html' },
  },
  {
    id: 'bp-cuff', key: 'bpCuff', label: 'Cuff size', hasNote: true,
    openehr: { archetype: BP, path: '/protocol[at0011]/items[at0013]', localCode: 'at0017' },
    value: 'Adult',
    terms: [
      { system: 'SNOMED CT', code: '246153002', display: 'Type of cuff', source: 'archetype' },
    ],
    fhir: null, how: 'none',
    fhirBinding: { strength: 'none' },
  },
  {
    id: 'pulse-rate', key: 'pulseRate', label: 'Rate', hasNote: true,
    openehr: { archetype: PULSE, path: '/data[at0002]/events[at0003]/data[at0001]/items[at0004]' },
    value: '78 /min',
    terms: [
      { system: 'SNOMED CT', code: '364075005', display: 'Heart rate', source: 'mapping' },
      { system: 'LOINC', code: '8867-4', display: 'Heart rate', source: 'fhirProfile' },
    ],
    fhir: 'Observation (heartrate profile)', how: 'mapped',
    fhirBinding: { strength: 'required-coding', slice: 'Observation.code.coding:HeartRateCode', url: 'https://hl7.org/fhir/R4/heartrate.html' },
  },
  {
    id: 'resp-rate', key: 'respRate', label: 'Rate',
    openehr: { archetype: RESP, path: '/data[at0001]/events[at0002]/data[at0003]/items[at0004]' },
    value: '16 /min',
    terms: [
      { system: 'SNOMED CT', code: '271625008', display: 'Rate of spontaneous respiration', source: 'archetype' },
      { system: 'LOINC', code: '9279-1', display: 'Respiratory rate', source: 'fhirProfile' },
    ],
    fhir: 'Observation (resprate profile)', how: 'bound',
    fhirBinding: { strength: 'required-coding', slice: 'Observation.code.coding:RespRateCode', url: 'https://hl7.org/fhir/R4/resprate.html' },
  },
  {
    id: 'temp', key: 'temp', label: 'Temperature', hasNote: true,
    openehr: { archetype: TEMP, path: '/data[at0002]/events[at0003]/data[at0001]/items[at0004]' },
    value: '37.1 Cel',
    terms: [
      { system: 'SNOMED CT', code: '386725007', display: 'Body temperature', source: 'archetype' },
      { system: 'LOINC', code: '8310-5', display: 'Body temperature', source: 'archetype' },
    ],
    fhir: 'Observation (bodytemp profile)', how: 'bound',
    fhirBinding: { strength: 'required-coding', slice: 'Observation.code.coding:BodyTempCode', url: 'https://hl7.org/fhir/R4/bodytemp.html' },
  },
  {
    id: 'temp-site', key: 'tempSite', label: 'Location of measurement',
    openehr: { archetype: TEMP, path: '/protocol[at0020]/items[at0021]', localCode: 'at0024' },
    value: 'Axilla',
    terms: [
      { system: 'SNOMED CT', code: '91470000', display: 'Axillary region structure', source: 'mapping' },
    ],
    fhir: 'Observation.bodySite', how: 'mapped',
    fhirBinding: { strength: 'example', url: 'https://hl7.org/fhir/R4/valueset-body-site.html' },
  },
  {
    id: 'spo2', key: 'spo2', label: 'SpO₂', hasNote: true,
    openehr: { archetype: SPO2, path: '/data[at0001]/events[at0002]/data[at0003]/items[at0006]' },
    value: '97/100',
    terms: [
      { system: 'SNOMED CT', code: '431314004', display: 'Peripheral oxygen saturation', source: 'archetype' },
      { system: 'LOINC', code: '59408-5', display: 'Oxygen saturation in Arterial blood by Pulse oximetry', source: 'archetype' },
      { system: 'LOINC', code: '2708-6', display: 'Oxygen saturation in Arterial blood', source: 'fhirProfile' },
    ],
    fhir: 'Observation (oxygensat profile)', how: 'bound',
    fhirBinding: { strength: 'required-coding', slice: 'Observation.code.coding:OxygenSatCode', url: 'https://hl7.org/fhir/R4/oxygensat.html' },
  },
];

export const VITAL_SIGNS: Scenario = {
  id: 'vital-signs',
  key: 'vitalSigns',
  number: 1,
  icon: 'monitor_heart',
  templateId: 'vital-signs-monitoring',
  archetypeCount: 5,
  openehr,
  fhir,
  items,
  points: 5,
  sources: [
    { role: 'template', url: 'https://github.com/CaboLabs/openEHR-SDK' },
    { role: 'archetypes', url: 'https://ckm.openehr.org/ckm/' },
    { role: 'specifications', url: 'https://specifications.openehr.org/releases/RM/latest/ehr.html' },
    { role: 'fhir', url: 'https://hl7.org/fhir/R4/observation-vitalsigns.html' },
    { role: 'fhir', url: 'https://hl7.org/fhir/R4/extension-observation-bodyposition.html' },
    { role: 'snomed', url: 'https://www.snomed.org/get-snomed' },
    { role: 'loinc', url: 'https://loinc.org/' },
    { role: 'mapping' },
  ],
};
