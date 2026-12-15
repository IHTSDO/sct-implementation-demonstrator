// Small builders for abridged openEHR canonical JSON and FHIR R4 JSON.
// Ported from github.com/aHoejen/snomed-in-openehr (Anne Højen, Apache-2.0).
//
// Any object can carry a `_link` marker (string or array of item ids). `extractLinks`
// (json-links.ts) strips the markers and records the JSON pointer of each marked object,
// so the same item can be highlighted in the openEHR and the FHIR JSON.

import { JsonObject } from './json-links';

type Link = string | string[];

export const text = (value: string): JsonObject => ({ _type: 'DV_TEXT', value });

export const codePhrase = (terminology: string, code: string): JsonObject => ({
  _type: 'CODE_PHRASE',
  terminology_id: { _type: 'TERMINOLOGY_ID', value: terminology },
  code_string: code,
});

/** TERM_MAPPING stating that `code` is equivalent to the value it is attached to. */
export const termMapping = (terminology: string, code: string): JsonObject => ({
  _type: 'TERM_MAPPING',
  match: '=',
  target: codePhrase(terminology, code),
});

/** DV_CODED_TEXT; `mappings` is a list of [terminology, code] pairs recorded as TERM_MAPPINGs. */
export function coded(value: string, terminology: string, code: string, mappings?: [string, string][]): JsonObject {
  const dv: JsonObject = { _type: 'DV_CODED_TEXT', value, defining_code: codePhrase(terminology, code) };
  if (mappings?.length) dv['mappings'] = mappings.map(([t, c]) => termMapping(t, c));
  return dv;
}

export const quantity = (magnitude: number, units: string): JsonObject => ({ _type: 'DV_QUANTITY', magnitude, units });
export const proportion = (numerator: number, denominator: number, type: number): JsonObject => ({ _type: 'DV_PROPORTION', numerator, denominator, type });
export const dateTime = (value: string): JsonObject => ({ _type: 'DV_DATE_TIME', value });

export function element(nodeId: string, name: string, value: JsonObject, link?: Link): JsonObject {
  return { _type: 'ELEMENT', name: text(name), archetype_node_id: nodeId, value, ...(link ? { _link: link } : {}) };
}

export const tree = (nodeId: string, name: string, items: JsonObject[]): JsonObject => ({ _type: 'ITEM_TREE', name: text(name), archetype_node_id: nodeId, items });

export const cluster = (archetypeId: string, name: string, items: JsonObject[], link?: Link): JsonObject => ({
  _type: 'CLUSTER',
  name: text(name),
  archetype_node_id: archetypeId,
  items,
  ...(link ? { _link: link } : {}),
});

export interface ObservationSpec {
  archetypeId: string;
  name: string;
  link?: Link;
  subjectLink?: Link;
  historyId: string;
  historyName: string;
  eventId: string;
  eventName: string;
  time: string;
  dataId: string;
  dataName: string;
  data: JsonObject[];
  stateId?: string;
  stateName?: string;
  state?: JsonObject[];
  protocolId?: string;
  protocolName?: string;
  protocol?: JsonObject[];
}

/** OBSERVATION with one POINT_EVENT. */
export function observation(s: ObservationSpec): JsonObject {
  const event: JsonObject = { _type: 'POINT_EVENT', name: text(s.eventName), archetype_node_id: s.eventId, time: dateTime(s.time), data: tree(s.dataId, s.dataName, s.data) };
  if (s.state) event['state'] = tree(s.stateId ?? '', s.stateName ?? '', s.state);
  return {
    _type: 'OBSERVATION',
    name: text(s.name),
    archetype_node_id: s.archetypeId,
    subject: { _type: 'PARTY_SELF', ...(s.subjectLink ? { _link: s.subjectLink } : {}) },
    data: { _type: 'HISTORY', name: text(s.historyName), archetype_node_id: s.historyId, origin: dateTime(s.time), events: [event] },
    ...(s.protocol ? { protocol: tree(s.protocolId ?? '', s.protocolName ?? '', s.protocol) } : {}),
    ...(s.link ? { _link: s.link } : {}),
  };
}

export interface EvaluationSpec {
  archetypeId: string;
  name: string;
  link?: Link;
  subjectLink?: Link;
  dataId: string;
  dataName: string;
  data: JsonObject[];
}

export function evaluation(s: EvaluationSpec): JsonObject {
  return {
    _type: 'EVALUATION',
    name: text(s.name),
    archetype_node_id: s.archetypeId,
    subject: { _type: 'PARTY_SELF', ...(s.subjectLink ? { _link: s.subjectLink } : {}) },
    data: tree(s.dataId, s.dataName, s.data),
    ...(s.link ? { _link: s.link } : {}),
  };
}

// FHIR helpers
export const SCT = 'http://snomed.info/sct';
export const LOINC = 'http://loinc.org';
export const UCUM = 'http://unitsofmeasure.org';
export const coding = (system: string, code: string, display: string): JsonObject => ({ system, code, display });
export const fhirQuantity = (value: number, unit: string, code = unit): JsonObject => ({ value, unit, system: UCUM, code });
export const VITAL_SIGNS_CATEGORY: JsonObject[] = [
  { coding: [coding('http://terminology.hl7.org/CodeSystem/observation-category', 'vital-signs', 'Vital Signs')] },
];
