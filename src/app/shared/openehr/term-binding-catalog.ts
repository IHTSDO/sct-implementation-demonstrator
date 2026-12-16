import { OptBinding, OptCode, OptNode, OptTemplate } from './opt-model';

/**
 * SNOMED CT content added by this demonstrator on top of the published openEHR archetypes:
 *
 * - SUGGESTED_BINDINGS: bindings the archetypes do not have, for nodes (what the item means),
 *   local codes (what one answer means) and free-text items (a value set to code them with).
 * - BINDING_REVIEWS: existing archetype bindings whose concept does not match the item well.
 *
 * Neither is part of the archetypes: the template files are never modified, and the UI always
 * labels this content as a suggestion. Codes were checked as active on SnowstormX in the
 * SNOMED CT International Edition 2026-07-01. `noteKey` points at `openehr.catalog.notes.<key>`.
 */
export interface SuggestedConcept {
  code: string;
  display: string;
  noteKey?: string;
}

export interface SuggestedValueSet {
  ecl: string;
  noteKey?: string;
}

interface ArchetypeSuggestions {
  /** at-code of a node -> concept for the node itself. */
  nodes?: Record<string, SuggestedConcept>;
  /** local at-code in a value list -> concept for that answer. */
  values?: Record<string, SuggestedConcept>;
  /** at-code of a free-text node -> SNOMED CT value set that could constrain it. */
  valueSets?: Record<string, SuggestedValueSet>;
}

export interface BindingReview {
  /** Why the current concept does not fit; `openehr.catalog.reviews.<key>`. */
  noteKey: string;
  /** A better matching concept, when there is one. */
  better?: SuggestedConcept;
}

const c = (code: string, display: string, noteKey?: string): SuggestedConcept => ({ code, display, ...(noteKey ? { noteKey } : {}) });

const STANDING = c('10904000', 'Orthostatic body position');
const SITTING = c('33586001', 'Sitting position');
const RECLINING = c('272580008', 'Semi-recumbent position');
const LYING = c('102538003', 'Recumbent body position', 'lying');
const BODY_POSITION = c('397155001', 'Body position');
const FINGER = c('7569003', 'Finger structure');
const TOE = c('29707007', 'Toe structure');
const PALPATION = c('113011001', 'Palpation');
const AUSCULTATION = c('37931006', 'Auscultation');
const MILD = c('255604002', 'Mild');
const MODERATE = c('6736007', 'Moderate severity');
const SEVERE = c('24484000', 'Severe');
const ACTIVE = c('55561003', 'Active');
const INACTIVE = c('73425007', 'Inactive');
const SEVERITY = c('246112005', 'Severity', 'attribute');
const CLINICAL_STATUS = c('263493007', 'Clinical status', 'attribute');
const FINDING_SITE = c('363698007', 'Finding site', 'attribute');

export const SUGGESTED_BINDINGS: Record<string, ArchetypeSuggestions> = {
  'openEHR-EHR-OBSERVATION.blood_pressure.v2': {
    nodes: {
      at0008: BODY_POSITION,
      at1005: c('228830002', 'Tilt angle'),
      at1043: c('248217000', 'State of consciousness and awareness', 'sleepStatus'),
    },
    values: {
      at1000: STANDING,
      at1001: SITTING,
      at1002: RECLINING,
      at1003: LYING,
      at1014: c('414585002', 'Left lateral tilt'),
      at0015: c('720740000', 'Blood pressure cuff, adult thigh type'),
      at0017: c('720737000', 'Blood pressure cuff, adult size', 'cuffSizes'),
      at1009: c('720736009', 'Blood pressure cuff, pediatric size'),
      at0025: c('368209003', 'Right upper arm structure', 'arm'),
      at0026: c('368208006', 'Left upper arm structure', 'arm'),
      at0027: c('11207009', 'Structure of right thigh'),
      at0028: c('61396006', 'Structure of left thigh'),
      at1020: c('9736006', 'Structure of right wrist region'),
      at1021: c('5951000', 'Structure of left wrist region'),
      at1026: c('6685009', 'Structure of right ankle'),
      at1031: c('51636004', 'Structure of left ankle'),
      at1032: FINGER,
      at1051: TOE,
      at1056: c('2402003', 'Structure of dorsum of foot'),
      at1036: AUSCULTATION,
      at1037: PALPATION,
      at1040: c('77938009', 'Arterial pressure monitoring, invasive method'),
      at1044: c('248218005', 'Awake'),
      at1045: c('248220008', 'Asleep'),
    },
    valueSets: { at1059: { ecl: '<< 392570002 |Blood pressure finding|' } },
  },
  'openEHR-EHR-OBSERVATION.pulse.v2': {
    nodes: {
      at0000: c('8499008', 'Pulse'),
      at0004: c('364075005', 'Heart rate', 'heartRate'),
      at0005: c('364095004', 'Pulse rhythm'),
      at0013: BODY_POSITION,
      at1030: c('271639008', 'Character of pulse'),
    },
    values: {
      at0006: c('271636001', 'Pulse regular'),
      at1028: c('61086009', 'Pulse irregular'),
      at0007: c('271638000', 'Pulse regularly irregular'),
      at0008: c('271637005', 'Pulse irregularly irregular'),
      at1003: STANDING,
      at1001: SITTING,
      at1002: RECLINING,
      at1000: LYING,
      at1025: c('54518005', 'Absent pulse'),
      at1032: PALPATION,
      at1033: AUSCULTATION,
      at1038: c('368504007', 'Structure of left radial artery'),
      at1039: c('368503001', 'Structure of right radial artery'),
      at1040: c('80891009', 'Heart structure'),
      at1041: c('113263003', 'Left common carotid artery structure'),
      at1042: c('65355003', 'Right common carotid artery structure'),
      at1043: c('113270003', 'Structure of left femoral artery'),
      at1044: c('69833005', 'Structure of right femoral artery'),
      at1048: c('723961002', 'Structure of left brachial artery'),
      at1049: c('723962009', 'Structure of right brachial artery'),
      at1047: FINGER,
      at1054: TOE,
      at1051: c('48800003', 'Ear lobule structure'),
    },
    valueSets: {
      at1023: { ecl: '<< 366199006 |Pulse finding|' },
      at1030: { ecl: '<< 366200009 |Finding of character of pulse|' },
    },
  },
  'openEHR-EHR-OBSERVATION.respiration.v2': {
    nodes: { at0000: c('364062005', 'Respiration observable'), at0065: BODY_POSITION },
    values: { at0063: c('241700002', 'Spontaneous respiration'), at0064: c('1023001', 'Apnea') },
    valueSets: { at0009: { ecl: '<< 106048009 |Respiratory finding|' } },
  },
  'openEHR-EHR-OBSERVATION.body_temperature.v2': {
    nodes: { at0000: c('386725007', 'Body temperature') },
    values: {
      at0022: c('74262004', 'Oral cavity structure'),
      at0023: c('84301002', 'External auditory canal structure'),
      at0024: c('91470000', 'Axillary region structure'),
      at0025: c('34402009', 'Rectum structure'),
      at0026: c('71836000', 'Nasopharyngeal structure'),
      at0027: c('89837001', 'Urinary bladder structure'),
      at0043: c('39937001', 'Skin structure'),
      at0051: c('76784001', 'Vaginal structure'),
      at0054: c('32849002', 'Esophageal structure'),
      at0055: c('26893007', 'Inguinal region structure', 'inguinal'),
      at0060: c('450721000', 'Structure of temporal region'),
      at0061: c('52795006', 'Forehead structure'),
      at0031: c('248160001', 'Undressed'),
    },
  },
  'openEHR-EHR-OBSERVATION.pulse_oximetry.v1': {
    nodes: { at0000: c('252465000', 'Pulse oximetry') },
    valueSets: {
      at0009: { ecl: '<< 442083009 |Anatomical or acquired body structure|' },
      at0058: { ecl: '<< 447755005 |Finding of oxygen saturation|' },
    },
  },
  'openEHR-EHR-COMPOSITION.vital_signs_monitoring.v1': { nodes: { at0000: c('61746007', 'Taking patient vital signs') } },
  'openEHR-EHR-COMPOSITION.encounter.v1': { nodes: { at0000: c('308335008', 'Patient encounter procedure') } },
  'openEHR-EHR-EVALUATION.problem_diagnosis.v1': {
    nodes: { at0002: c('439401001', 'Diagnosis'), at0005: SEVERITY, at0012: FINDING_SITE, at0077: c('298059007', 'Date of onset') },
    values: {
      at0047: MILD,
      at0048: MODERATE,
      at0049: SEVERE,
      at0074: c('415684004', 'Suspected'),
      at0075: c('2931005', 'Probable diagnosis'),
      at0076: c('410605003', 'Confirmed present'),
    },
  },
  'openEHR-EHR-CLUSTER.problem_qualifier.v2': {
    nodes: { at0003: CLINICAL_STATUS },
    values: {
      at0026: ACTIVE,
      at0027: INACTIVE,
      at0096: c('255227004', 'Recurrent'),
      at0084: c('723506003', 'Resolved'),
      at0097: c('263855007', 'Relapse phase'),
      at0090: c('277022003', 'Remission phase'),
    },
  },
  'openEHR-EHR-EVALUATION.adverse_reaction_risk.v2': {
    nodes: {
      at0000: c('420134006', 'Propensity to adverse reaction'),
      at0002: c('246075003', 'Causative agent', 'attribute'),
      at0130: CLINICAL_STATUS,
    },
    values: {
      at0065: c('410605003', 'Confirmed present'),
      at0066: c('723511001', 'Refuted'),
      at0131: ACTIVE,
      at0132: INACTIVE,
    },
  },
  'openEHR-EHR-CLUSTER.adverse_reaction_event.v1': {
    nodes: { at0000: c('281647001', 'Adverse reaction'), at0010: SEVERITY, at0017: c('410675002', 'Route of administration', 'attribute') },
    values: { at0011: MILD, at0012: MODERATE, at0013: SEVERE },
    valueSets: {
      at0001: { ecl: '<< 105590001 |Substance|' },
      at0017: { ecl: '<< 284009009 |Route of administration value|', noteKey: 'route' },
    },
  },
  // One archetype excludes both problems and allergies: the template's name for the copy says which.
  'openEHR-EHR-EVALUATION.exclusion_global.v1': {
    valueSets: { at0002: { ecl: '(<< 160245001 |No current problems or disability| OR << 716186003 |No known allergy|)', noteKey: 'exclusion' } },
  },
  'openEHR-EHR-OBSERVATION.exam.v1': {
    nodes: { at0000: c('5880005', 'Physical examination', 'exam') },
    valueSets: {
      at0006: { ecl: '<< 404684003 |Clinical finding|' },
      at0011: { ecl: '<< 442083009 |Anatomical or acquired body structure|' },
    },
  },
  'openEHR-EHR-CLUSTER.exam.v2': { nodes: { at0001: FINDING_SITE } },
};

/** Existing archetype bindings to look at again, by archetype, then at-code. */
export const BINDING_REVIEWS: Record<string, Record<string, BindingReview>> = {
  'openEHR-EHR-OBSERVATION.blood_pressure.v2': {
    at0013: { noteKey: 'cuffSize', better: c('722471002', 'Size of blood pressure cuff') },
  },
  'openEHR-EHR-OBSERVATION.respiration.v2': {
    at0005: { noteKey: 'regularity', better: c('248582003', 'Rhythm of respiration') },
    at0006: { noteKey: 'regular', better: c('5467003', 'Normal respiratory rhythm') },
    at0024: { noteKey: 'narrative' },
    at0069: { noteKey: 'lying', better: LYING },
  },
  'openEHR-EHR-OBSERVATION.pulse_oximetry.v1': {
    at0015: { noteKey: 'inspiredOxygen', better: c('250774007', 'Inspired oxygen concentration') },
  },
};

const hasBinding = (bindings: OptBinding[] | undefined) => !!bindings?.some((b) => b.family === 'SNOMED CT');

/** Suggested concept for a node that has no SNOMED CT binding of its own. */
export function suggestedNodeBinding(node: OptNode): SuggestedConcept | null {
  if (!node.archetypeRootId || !node.nodeId || node.kind === 'slot' || node.removed || hasBinding(node.bindings)) return null;
  return SUGGESTED_BINDINGS[node.archetypeRootId]?.nodes?.[node.nodeId] ?? null;
}

/** Suggested concept for one local code that has no SNOMED CT binding. */
export function suggestedValueBinding(archetypeId: string | null, code: OptCode): SuggestedConcept | null {
  if (!archetypeId || hasBinding(code.bindings)) return null;
  return SUGGESTED_BINDINGS[archetypeId]?.values?.[code.code] ?? null;
}

/** Suggested SNOMED CT value set for an item that only takes free text. */
export function suggestedValueSet(node: OptNode): SuggestedValueSet | null {
  if (!node.archetypeRootId || !node.nodeId || node.kind !== 'element' || node.removed) return null;
  if (node.values.some((v) => v.codeSet)) return null;
  return SUGGESTED_BINDINGS[node.archetypeRootId]?.valueSets?.[node.nodeId] ?? null;
}

/** Review note for an existing SNOMED CT binding, when its concept does not fit the item. */
export function bindingReview(b: Pick<OptBinding, 'archetypeId' | 'target' | 'family'>): BindingReview | null {
  return b.family === 'SNOMED CT' ? BINDING_REVIEWS[b.archetypeId]?.[b.target] ?? null : null;
}

export interface SuggestionRow {
  node: OptNode;
  kind: 'node' | 'value' | 'valueSet';
  /** at-code the suggestion applies to. */
  target: string;
  text: string;
  code: string | null;
  display: string | null;
  ecl: string | null;
  noteKey?: string;
}

/** Every suggestion that applies to a template, in tree order. */
export function suggestionsFor(template: OptTemplate): SuggestionRow[] {
  const rows: SuggestionRow[] = [];
  for (const node of template.nodes) {
    const own = suggestedNodeBinding(node);
    if (own) rows.push({ node, kind: 'node', target: node.nodeId!, text: node.name, code: own.code, display: own.display, ecl: null, noteKey: own.noteKey });
    for (const dv of node.values) {
      if (dv.codeSet?.kind !== 'local') continue;
      for (const code of dv.codeSet.codes) {
        const s = suggestedValueBinding(node.archetypeRootId, code);
        if (s) rows.push({ node, kind: 'value', target: code.code, text: code.text ?? code.code, code: s.code, display: s.display, ecl: null, noteKey: s.noteKey });
      }
    }
    const vs = suggestedValueSet(node);
    if (vs) rows.push({ node, kind: 'valueSet', target: node.nodeId!, text: node.name, code: null, display: null, ecl: vs.ecl, noteKey: vs.noteKey });
  }
  return rows;
}
