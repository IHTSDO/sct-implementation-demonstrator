/**
 * Declarative immunization schedule model used by the EHR lab Immunizations module.
 *
 * One ScheduleDocument is generated per source by an offline importer and committed under
 * src/assets/immunization-schedules/:
 *   - cdc-cdsi.json  <- CDC CDSi Supporting Data (XML), scripts/import-cdsi-schedules.js
 *   - who-dak.json   <- WHO SMART DAK IMMZ decision-support logic workbook (D18.S schedule
 *                       tables), scripts/import-who-dak-schedules.js
 *
 * The shape follows the CDSi concepts (antigen series -> series doses with age and interval
 * windows, preferable/allowable vaccines, conditional skips) because CDSi is the most
 * complete declarative source. WHO content is mapped onto the same concepts, so the
 * forecasting engine and the calendar UI do not depend on where a schedule came from.
 *
 * The model describes schedules only. Patient-specific results (due, overdue, complete)
 * are produced by the forecasting engine as FHIR ImmunizationRecommendation resources.
 */

/** Shared antigen identifiers used by every source, e.g. 'measles', 'pertussis', 'hepb'. */
export type AntigenId = string;

/**
 * A signed calendar offset. Components are applied in the CDSi order: years, months,
 * weeks, then days. Negative values express grace periods, e.g. "12 months - 4 days" is
 * { months: 12, days: -4 }.
 */
export interface Offset {
  years?: number;
  months?: number;
  weeks?: number;
  days?: number;
  hours?: number;
}

export interface Coding {
  system: string;
  code: string;
  display?: string;
}

export interface ScheduleDocument {
  meta: ScheduleSourceMeta;
  antigens: AntigenDef[];
  /** Calendar rows: how antigens are grouped when shown and ordered (MMR, DTaP, HepB...). */
  vaccineGroups: VaccineGroupDef[];
  /** Vaccine catalog used to decide which antigens an administered vaccine covers. */
  vaccines: VaccineDef[];
  series: Series[];
  /** Named choices a deployment must make (e.g. measles transmission level). */
  contexts?: ScheduleContextDef[];
}

export interface ScheduleSourceMeta {
  id: 'cdc-cdsi' | 'who-dak' | string;
  title: string;
  publisher: string;
  sourceVersion: string;
  sourceUrl: string;
  license: string;
  attribution: string;
  importedAt: string;
  importer: string;
  /** Human-readable notes about what the importer simplified or left out. */
  notes?: string[];
}

export interface AntigenDef {
  id: AntigenId;
  name: string;
  /** Target disease, filled from a curated SNOMED CT map (disorder concept). */
  targetDisease?: Coding;
}

export interface VaccineGroupDef {
  id: string;
  name: string;
  antigens: AntigenId[];
  displayOrder: number;
  /**
   * WHO summary-table category. The calendar shows 'all' by default and lets the user
   * add the others. Absent means 'all'.
   */
  recommendationScope?: 'all' | 'regional' | 'high-risk' | 'programme-specific';
}

export interface VaccineDef {
  /** CVX code when the source has one; otherwise a source-local id. */
  id: string;
  name: string;
  cvx?: string;
  /** SNOMED CT vaccine product, filled from a curated map. */
  snomed?: Coding;
  antigens: VaccineAntigenAssociation[];
}

export interface VaccineAntigenAssociation {
  antigen: AntigenId;
  /** Some products only count for an antigen within an age range (CDSi association ages). */
  beginAge?: Offset;
  endAge?: Offset;
}

export interface ScheduleContextDef {
  id: string;
  name: string;
  options: { value: string; label: string }[];
  defaultValue: string;
}

export type SeriesKind =
  | 'standard'      // routine schedule for healthy people
  | 'catch-up'      // delayed or interrupted start
  | 'risk'          // indication-based (CDSi risk series)
  | 'pregnancy'
  | 'supplementary'; // optional extra doses (e.g. WHO MCV0)

export interface Series {
  id: string;
  name: string;
  vaccineGroup: string;
  /** Antigens a dose of this series protects against, unless a dose narrows it. */
  antigens: AntigenId[];
  kind: SeriesKind;
  /** The series the calendar shows when nothing else selects one. */
  isDefault: boolean;
  /** Lower is preferred among series of the same group that the patient qualifies for. */
  preference: number;
  /** Series in the same group compete; the engine picks one per group (CDSi seriesGroup). */
  seriesGroup?: string;
  selection: SeriesSelection;
  doses: SeriesDose[];
  /** Identifier in the source, e.g. 'IMMZ.D18.S.DTP.On-time start schedule'. */
  sourceRef: string;
}

export interface SeriesSelection {
  minAgeToStart?: Offset;
  maxAgeToStart?: Offset;
  gender?: 'female' | 'male';
  /** Only applies when the deployment context matches, e.g. measles transmission = low. */
  context?: { id: string; value: string };
}

export interface SeriesDose {
  /** 1-based position in the series. */
  doseNumber: number;
  label: string;
  /** Narrower antigen list for this dose (e.g. WHO Td boosters inside the DTP series). */
  antigens?: AntigenId[];
  age: AgeWindow;
  intervals: DoseInterval[];
  preferableVaccines: VaccineRef[];
  allowableVaccines: VaccineRef[];
  skipRules: SkipRule[];
  /** Repeats indefinitely at its interval (e.g. Td every 10 years, yearly influenza). */
  recurring: boolean;
  /** False for doses kept for evaluation only (CDSi "Dose is never forecasted"). */
  forecast: boolean;
  guidance?: string;
  /** Why a curator changed this dose (WHO "Member State" decisions and similar). */
  curationNote?: string;
  /** Source text the importer could not translate; shown to curators, never to the engine. */
  unresolved?: { field: string; text: string }[];
}

/**
 * Age window of a dose. Names follow CDSi:
 *   absMin <= min <= earliestRec (due) <= latestRec (overdue after) <= max (expires)
 */
export interface AgeWindow {
  absMin?: Offset;
  min?: Offset;
  earliestRec?: Offset;
  latestRec?: Offset;
  max?: Offset;
}

export interface DoseInterval {
  /** Measured from the previous dose in the series, a specific target dose, or the most recent vaccine of listed types. */
  from: 'previous' | 'mostRecent' | { targetDose: number };
  mostRecentVaccines?: string[];
  absMin?: Offset;
  min?: Offset;
  earliestRec?: Offset;
  latestRec?: Offset;
}

export interface VaccineRef {
  vaccineId: string;
  beginAge?: Offset;
  endAge?: Offset;
  /** Preferable vaccines that the forecast may name as the product to order. */
  forecastVaccineType?: boolean;
}

export type SkipContext = 'evaluation' | 'forecast' | 'both';
export type Logic = 'and' | 'or';

export interface SkipRule {
  context: SkipContext;
  /** How the sets combine. */
  logic: Logic;
  sets: SkipSet[];
}

export interface SkipSet {
  description: string;
  logic: Logic;
  conditions: SkipCondition[];
}

export type SkipCondition =
  | { type: 'age'; beginAge?: Offset; endAge?: Offset }
  | { type: 'interval'; interval: Offset }
  | {
      type: 'vaccineCount';
      /** Count doses given within an age range or a date range. */
      by: 'age' | 'date' | 'dateAndAge';
      beginAge?: Offset;
      endAge?: Offset;
      startDate?: string;
      endDate?: string;
      count: number;
      comparison: 'greaterThan' | 'lessThan' | 'equalTo';
      doseType: 'total' | 'valid';
      vaccineIds?: string[];
    }
  /** True when any series of the listed series groups (same antigen) is complete. */
  | { type: 'completedSeries'; seriesGroups: string[] };
