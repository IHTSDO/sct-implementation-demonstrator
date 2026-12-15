import { JsonObject } from '../../shared/openehr/json-links';

/** How an item travels from the openEHR record to the FHIR message. */
export type How = 'bound' | 'coded' | 'direct' | 'context' | 'fhir-code' | 'mapped' | 'text' | 'none';

/** Plain-language outcome of `How`, from best to worst. */
export type Outcome = 'automatic' | 'rule' | 'decision' | 'lost';

export const OUTCOMES: { key: Outcome; icon: string; hows: How[] }[] = [
  { key: 'automatic', icon: 'check_circle', hows: ['bound', 'coded', 'direct', 'context'] },
  { key: 'rule', icon: 'swap_horiz', hows: ['fhir-code'] },
  { key: 'decision', icon: 'help', hows: ['mapped'] },
  { key: 'lost', icon: 'cancel', hows: ['text', 'none'] },
];

export const outcomeOf = (how: How): Outcome => OUTCOMES.find((o) => o.hows.includes(how))!.key;
export const outcomeIcon = (o: Outcome): string => OUTCOMES.find((x) => x.key === o)!.icon;

/** Where a code comes from. `possible`: could have been recorded, but was not. */
export type TermSource = 'archetype' | 'recorded' | 'mapping' | 'fhirProfile' | 'fhirCode' | 'possible';

export interface ScenarioTerm {
  system: string;
  code: string;
  display: string;
  source: TermSource;
}

export type BindingStrength = 'required-coding' | 'required' | 'extensible' | 'preferred' | 'example' | 'none';

/** One recorded item followed across openEHR, SNOMED CT and FHIR. */
export interface ScenarioItem {
  id: string;
  /** Translation key under `scenarios.<scenario>.items`. */
  key: string;
  /** Archetype name of the item (English, as in the template). */
  label: string;
  /** The label is a description, not an archetype name: show its translation. */
  translateLabel?: boolean;
  hasNote?: boolean;
  openehr: {
    archetype: string;
    /** Name of the copy, when the template uses the archetype more than once. */
    instance?: string;
    /** Archetype path; null for reference model attributes such as `subject`. */
    path: string | null;
    localCode?: string;
    rm?: string;
  };
  value: string;
  terms: ScenarioTerm[];
  fhir: string | null;
  fhirPointers?: string[];
  how: How;
  fhirBinding: { strength: BindingStrength; slice?: string; url?: string };
}

export interface Scenario {
  id: string;
  key: string;
  number: number;
  icon: string;
  /** Id in OPENEHR_TEMPLATES. */
  templateId: string;
  /** Archetypes inside the template, not counting its root. */
  archetypeCount: number;
  /** Canonical JSON with `_link` markers naming items. */
  openehr: JsonObject;
  fhir: JsonObject;
  items: ScenarioItem[];
  /** Number of `points` texts. */
  points: number;
  sources: { role: string; url?: string }[];
}
