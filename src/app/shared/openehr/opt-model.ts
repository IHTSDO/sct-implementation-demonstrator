/** Typed model of a parsed openEHR Operational Template (OPT 1.4). */

export interface OptInterval {
  lower: number | null;
  upper: number | null;
  lowerIncluded: boolean;
  upperIncluded: boolean;
}

export interface OptTerm {
  text?: string;
  description?: string;
  comment?: string;
}

/** A term binding as declared by an archetype, normalised. */
export interface OptArchetypeBinding {
  terminology: string;
  terminologyRaw: string;
  version: string | null;
  code: string;
  codeRaw: string;
  family: string;
  declaredTerminology: string;
  target: string;
}

export type OptBindingTarget = 'node' | 'value' | 'unmatched';

/** One row of the bindings table: a binding resolved against the template. */
export interface OptBinding {
  archetypeId: string;
  archetypeNodeRef: string | null;
  nodeRef: string | null;
  path: string | null;
  archetypePath: string | null;
  target: string;
  targetKind: OptBindingTarget;
  text: string | null;
  terminology: string;
  terminologyRaw: string;
  family: string;
  version: string | null;
  code: string;
  codeRaw: string;
}

export interface OptCode {
  code: string;
  text: string | null;
  description?: string | null;
  ordinal?: number;
  bindings?: OptBinding[];
}

/** An external value set reference (`referenceSetUri` or an ac-code). */
export interface OptValueSetReference {
  uri: string | null;
  kind: string;
  terminology: string | null;
  valueSetUrl?: string | null;
  ecl?: string | null;
  query?: string;
}

export interface OptCodeSet {
  kind: 'local' | 'external' | 'external-list' | 'external-any';
  terminology: string | null;
  codes: OptCode[];
  reference?: OptValueSetReference;
  constraintRef?: { code: string; text: string | null; description: string | null };
  /** For local lists: how many codes carry an archetype binding. */
  boundCount?: number;
}

export interface OptUnit {
  units: string;
  magnitude: OptInterval | null;
  precision: OptInterval | null;
}

export interface OptDataValue {
  rmType: string;
  constraintType: string;
  property?: { terminology: string; code: string; text: string | null };
  units?: OptUnit[];
  ordinals?: { value: number; code: string; terminology: string; text: string | null; description: string | null }[];
  codeSet?: OptCodeSet;
  attributes?: { attribute: string; constraint: string }[];
}

export interface OptAttribute {
  name: string;
  multiple: boolean;
  existence: OptInterval | null;
  cardinality: OptInterval | null;
}

export type OptNodeKind = 'archetype_root' | 'slot' | 'element' | 'structure';

export interface OptNode {
  id: string;
  kind: OptNodeKind;
  rmType: string;
  constraintType: string;
  nodeId: string | null;
  archetypeId: string | null;
  occurrences: OptInterval | null;
  rmAttribute: string | null;
  attribute: OptAttribute | null;
  children: OptNode[];
  values: OptDataValue[];
  attributeValues: { attribute: string; values: OptDataValue[] }[];
  bindings: OptBinding[];
  parentId: string | null;
  depth: number;
  name: string;
  archetypeText: string | null;
  templateName: string | null;
  description: string | null;
  comment: string | null;
  /** Archetype id and node id of the nearest enclosing archetype root. */
  archetypeRootId: string | null;
  archetypeRootRef: string | null;
  removed: boolean;
  slot?: { includes: string[]; excludes: string[] };
  /** Set when siblings share an at-code or archetype and need a name predicate. */
  namePredicate?: string;
  path: string;
  archetypePath: string;
  valuePath?: string;
  archetypeValuePath?: string;
}

export interface OptArchetype {
  archetypeId: string;
  nodeRef: string;
  terms: Map<string, OptTerm>;
  bindings: OptArchetypeBinding[];
}

/** Facts worth pointing out when teaching; arrays hold node ids. */
export interface OptFindings {
  elements: number;
  elementsBound: number;
  unboundElements: string[];
  localOnlyValueSets: string[];
  partlyBoundValueSets: string[];
  externalValueSets: string[];
  versionStamped: number;
  removed: string[];
  slots: string[];
  unmatchedBindings: number;
}

export interface OptTemplate {
  templateId: string;
  uid: string | null;
  concept: string;
  language: string;
  purpose: string | null;
  archetypes: OptArchetype[];
  bindings: OptBinding[];
  nodes: OptNode[];
  root: OptNode;
  findings: OptFindings;
}
