import { addOffset, compareDates, IsoDate, maxDate, reached } from './immunization-dates';
import {
  AgeWindow,
  Offset,
  AntigenId,
  DoseInterval,
  Series,
  SeriesDose,
  SeriesKind,
  ScheduleDocument,
  SkipCondition,
  SkipContext,
  SkipRule,
  VaccineCatalog,
  VaccineGroupDef,
} from './immunization-schedule.model';

/**
 * Immunization forecasting engine.
 *
 * A simplified take on the CDSi logic, written for any ScheduleDocument (CDC CDSi or WHO DAK):
 *  1. Each administered dose is mapped to the antigens it covers through the SNOMED CT vaccine
 *     catalog (CVX through the schedule's own catalog as a fallback).
 *  2. For every competing set of series (same antigens and series group) the engine evaluates
 *     each eligible series against the patient's doses: age and interval checks with the
 *     absolute minimums, and conditional skips.
 *  3. The best series is kept (complete first, then most valid doses, then the default and
 *     preferred one), and its remaining doses are forecast: earliest, due, overdue and
 *     expiry dates, projecting later doses as if each one were given on its due date.
 *
 * Deliberate simplifications, documented in the module README: matching is by antigen, not
 * by product (allowable/preferable vaccine lists are not enforced); no contraindications,
 * immunity evidence, live-virus spacing or risk indications; a "completed series" skip
 * condition is never met; recurring doses are projected once.
 */

export interface AdministeredDose {
  id: string;
  date: IsoDate;
  snomedCode?: string;
  cvx?: string;
  display?: string;
}

export interface ForecastPatient {
  birthDate: IsoDate;
  gender?: 'male' | 'female' | 'other' | 'unknown';
}

export interface ForecastOptions {
  asOf: IsoDate;
  /** Deployment choices, e.g. { 'measles-transmission': 'low' }. Defaults come from the document. */
  contexts?: Record<string, string>;
  /** Series kinds to consider. Default: ['standard']. */
  kinds?: SeriesKind[];
  /** WHO recommendation scopes to include. Default: ['all']. */
  scopes?: NonNullable<VaccineGroupDef['recommendationScope']>[];
  /**
   * Childhood cut-off (e.g. { years: 19 }). Once the patient is past it, pending doses whose
   * recommended date falls before it are not evaluated: an adult is not asked for BCG or
   * infant series, and nothing is assumed about them. Recorded doses are still evaluated,
   * and repeating doses (influenza, COVID-19, Td boosters) are always forecast.
   */
  childhoodCutoff?: Offset;
}

export type DoseStatus =
  | 'given'          // administered and valid
  | 'ignored'        // childhood dose of a patient past the childhood cut-off: not evaluated
  | 'skipped'        // not needed for this patient (conditional skip)
  | 'due'            // can and should be given now
  | 'overdue'        // past the overdue date
  | 'upcoming'       // in the future
  | 'expired';       // past the maximum age

export interface DoseResult {
  dose: SeriesDose;
  status: DoseStatus;
  administered?: AdministeredDose;
  earliest?: IsoDate;
  due?: IsoDate;
  overdue?: IsoDate;
  expires?: IsoDate;
  /** Dates computed assuming the earlier forecast doses are given on their due date. */
  projected: boolean;
  skipReason?: string;
  /**
   * SNOMED CT products that fit this pending dose: CDSi's preferable vaccine types valid at the
   * dose's date, mapped to products (exact matches first). Empty when the schedule names none.
   */
  products?: string[];
}

export interface InvalidDose {
  administered: AdministeredDose;
  targetDose: number;
  reason: 'too-young' | 'too-soon' | 'too-old' | 'vaccine-not-allowed';
}

export interface SeriesForecast {
  series: Series;
  doses: DoseResult[];
  complete: boolean;
  validCount: number;
  /** Childhood doses not evaluated (see ForecastOptions.childhoodCutoff). */
  ignoredCount: number;
  invalid: InvalidDose[];
  /** The first dose still to give, if any. */
  next?: DoseResult;
}

export interface GroupForecast {
  vaccineGroup: VaccineGroupDef;
  series: SeriesForecast[];
}

export interface ForecastResult {
  source: string;
  asOf: IsoDate;
  patient: ForecastPatient;
  groups: GroupForecast[];
  /** Administered doses the catalog could not link to any antigen. */
  unmatched: AdministeredDose[];
}

const DEFAULT_INTERVAL = { weeks: 4 };

/**
 * CDSi's per-dose vaccine rules work on vaccine types (CVX). These indexes connect them to
 * SNOMED CT products through the catalog's CVX map.
 */
export interface ProductRules {
  /** Product -> CVX types it can be. Groupers are absent: they only say which antigens. */
  productToCvx: Map<string, Set<string>>;
  /** CVX -> products, exact matches first, without groupers. */
  cvxToProducts: Map<string, string[]>;
}

export function productRules(catalog: VaccineCatalog): ProductRules {
  const groupers = new Set(catalog.products.filter((p) => p.grouper).map((p) => p.code));
  const cvxToProducts = new Map<string, string[]>();
  // Per product, the CVX types it matches exactly, keeping only the most specific ones:
  // bOPV is "OPV bivalent", not "polio, unspecified"; a generic polio product is "unspecified".
  const best = new Map<string, { specificity: number; cvx: Set<string> }>();
  const broader = new Map<string, Set<string>>();
  for (const entry of catalog.cvx ?? []) {
    const codes = entry.products.filter((p) => !groupers.has(p.code));
    const exact = codes.filter((p) => p.exact).map((p) => p.code);
    cvxToProducts.set(entry.cvx, exact.length ? exact : codes.map((p) => p.code));
    for (const { code, exact: isExact } of codes) {
      if (!isExact) {
        // The product says less than the CVX (generic MMR, hexavalent without "acellular"):
        // it could be that vaccine type, so the type counts as a candidate.
        broader.set(code, (broader.get(code) ?? new Set<string>()).add(entry.cvx));
        continue;
      }
      const current = best.get(code);
      if (!current || entry.specificity > current.specificity) best.set(code, { specificity: entry.specificity, cvx: new Set([entry.cvx]) });
      else if (entry.specificity === current.specificity) current.cvx.add(entry.cvx);
    }
  }
  const productToCvx = new Map<string, Set<string>>();
  for (const code of new Set([...best.keys(), ...broader.keys()])) {
    productToCvx.set(code, new Set([...(best.get(code)?.cvx ?? []), ...(broader.get(code) ?? [])]));
  }
  return { productToCvx, cvxToProducts };
}

/** Vaccine types of a dose that apply at a given date (CDSi begin and end ages). */
function vaccinesAt(refs: SeriesDose['preferableVaccines'], date: IsoDate, birth: IsoDate): string[] {
  return refs
    .filter((v) => (!v.beginAge || reached(date, birth, v.beginAge)) && !(v.endAge && reached(date, birth, v.endAge)))
    .map((v) => v.vaccineId);
}

/**
 * Whether a given vaccine may count for a dose under the schedule's vaccine lists. A dose
 * with no lists (WHO), or a product the CVX map cannot place (a grouper, an unmapped code),
 * is judged by antigens only.
 */
function vaccineAllowed(dose: SeriesDose, given: MatchedDose, birth: IsoDate, rules?: ProductRules): boolean {
  const refs = [...dose.preferableVaccines, ...dose.allowableVaccines];
  if (!refs.length || !rules) return true;
  const types = given.cvx ? new Set([given.cvx]) : given.snomedCode ? rules.productToCvx.get(given.snomedCode) : undefined;
  if (!types?.size) return true;
  return vaccinesAt(refs, given.date, birth).some((cvx) => types.has(cvx));
}

/** Products for a pending dose: the preferable vaccine types valid on that date, as SNOMED CT products. */
function productsFor(dose: SeriesDose, date: IsoDate, birth: IsoDate, rules?: ProductRules): string[] {
  if (!rules || !dose.preferableVaccines.length) return [];
  const codes = vaccinesAt(dose.preferableVaccines, date, birth).flatMap((cvx) => rules.cvxToProducts.get(cvx) ?? []);
  return [...new Set(codes)];
}

interface MatchedDose extends AdministeredDose {
  antigens: Set<AntigenId>;
}

/** One dose on a series' timeline: given (valid or not) or projected by the forecast. */
interface TimelineEntry {
  date: IsoDate;
  valid: boolean;
  projected: boolean;
  cvx?: string;
}

// ---------------------------------------------------------------------------
// Antigen matching
// ---------------------------------------------------------------------------

export function antigensForDose(dose: AdministeredDose, doc: ScheduleDocument, catalog: VaccineCatalog, birthDate: IsoDate): Set<AntigenId> {
  const result = new Set<AntigenId>();
  const product = dose.snomedCode ? catalog.products.find((p) => p.code === dose.snomedCode) : undefined;
  product?.antigens.forEach((a) => result.add(a));
  if (!result.size && dose.cvx) {
    const vaccine = doc.vaccines.find((v) => v.cvx === dose.cvx || v.id === dose.cvx);
    vaccine?.antigens.forEach((assoc) => {
      const begins = !assoc.beginAge || reached(dose.date, birthDate, assoc.beginAge);
      const ends = assoc.endAge && reached(dose.date, birthDate, assoc.endAge);
      if (begins && !ends) result.add(assoc.antigen);
    });
  }
  return result;
}

const neededAntigens = (series: Series, dose: SeriesDose): AntigenId[] => dose.antigens ?? series.antigens;

// ---------------------------------------------------------------------------
// Conditional skips
// ---------------------------------------------------------------------------

function conditionMet(condition: SkipCondition, refDate: IsoDate, birthDate: IsoDate, timeline: TimelineEntry[]): boolean {
  switch (condition.type) {
    case 'age': {
      const after = !condition.beginAge || reached(refDate, birthDate, condition.beginAge);
      const before = !condition.endAge || !reached(refDate, birthDate, condition.endAge);
      return after && before;
    }
    case 'interval': {
      const last = timeline.filter((e) => compareDates(e.date, refDate) < 0).pop();
      return !!last && reached(refDate, last.date, condition.interval);
    }
    case 'vaccineCount': {
      const count = timeline.filter((e) => {
        if (compareDates(e.date, refDate) >= 0) return false;
        if (condition.doseType === 'valid' && !e.valid) return false;
        if (condition.vaccineIds && e.cvx && !condition.vaccineIds.includes(e.cvx)) return false;
        if (condition.beginAge && !reached(e.date, birthDate, condition.beginAge)) return false;
        if (condition.endAge && reached(e.date, birthDate, condition.endAge)) return false;
        if (condition.startDate && e.date.replace(/-/g, '') < condition.startDate) return false;
        if (condition.endDate && e.date.replace(/-/g, '') >= condition.endDate) return false;
        return true;
      }).length;
      if (condition.comparison === 'greaterThan') return count > condition.count;
      if (condition.comparison === 'lessThan') return count < condition.count;
      return count === condition.count;
    }
    case 'completedSeries':
      return false;
  }
}

function shouldSkip(rules: SkipRule[], context: Exclude<SkipContext, 'both'>, refDate: IsoDate, birthDate: IsoDate, timeline: TimelineEntry[]): string | undefined {
  for (const rule of rules) {
    if (rule.context !== context && rule.context !== 'both') continue;
    const results = rule.sets.map((set) => {
      const met = set.conditions.map((c) => conditionMet(c, refDate, birthDate, timeline));
      return { set, ok: set.logic === 'or' ? met.some(Boolean) : met.every(Boolean) };
    });
    const hit = rule.logic === 'and' ? results.every((r) => r.ok) : results.some((r) => r.ok);
    if (hit) return results.find((r) => r.ok)?.set.description || 'Conditional skip';
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Dose windows
// ---------------------------------------------------------------------------

function intervalReference(interval: DoseInterval, previous: IsoDate | undefined, dated: Map<number, IsoDate>, lastAny: IsoDate | undefined): IsoDate | undefined {
  if (interval.from === 'previous') return previous;
  if (interval.from === 'mostRecent') return lastAny;
  return dated.get(interval.from.targetDose);
}

interface Window {
  absMin?: IsoDate;
  earliest?: IsoDate;
  due?: IsoDate;
  overdue?: IsoDate;
  expires?: IsoDate;
}

function doseWindow(dose: SeriesDose, birthDate: IsoDate, previous: IsoDate | undefined, dated: Map<number, IsoDate>, lastAny: IsoDate | undefined): Window {
  const age: AgeWindow = dose.age;
  const at = (o?: Parameters<typeof addOffset>[1]) => (o ? addOffset(birthDate, o) : undefined);
  const w: Window = {
    absMin: at(age.absMin ?? age.min),
    earliest: at(age.min ?? age.absMin),
    due: at(age.earliestRec ?? age.min),
    overdue: at(age.latestRec),
    expires: at(age.max),
  };
  for (const interval of dose.intervals) {
    const ref = intervalReference(interval, previous, dated, lastAny);
    if (!ref) continue;
    const from = (o?: Parameters<typeof addOffset>[1]) => (o ? addOffset(ref, o) : undefined);
    w.absMin = maxDate(w.absMin, from(interval.absMin ?? interval.min));
    w.earliest = maxDate(w.earliest, from(interval.min ?? interval.absMin));
    w.due = maxDate(w.due, from(interval.earliestRec ?? interval.min));
    w.overdue = maxDate(w.overdue, from(interval.latestRec));
  }
  w.due = maxDate(w.due, w.earliest);
  return w;
}

// ---------------------------------------------------------------------------
// One series
// ---------------------------------------------------------------------------

export function evaluateSeries(series: Series, doses: MatchedDose[], patient: ForecastPatient, asOf: IsoDate, childhoodEnds?: IsoDate, rules?: ProductRules): SeriesForecast {
  const birth = patient.birthDate;
  const pool = doses
    .filter((d) => series.antigens.some((a) => d.antigens.has(a)) && compareDates(d.date, asOf) <= 0)
    .sort((a, b) => compareDates(a.date, b.date));
  const results: DoseResult[] = [];
  const invalid: InvalidDose[] = [];
  const dated = new Map<number, IsoDate>();
  const timeline: TimelineEntry[] = [];
  let previous: IsoDate | undefined;
  let cursor = 0;
  let target = 0;

  // Evaluation: consume administered doses in date order against the target doses.
  while (target < series.doses.length && cursor < pool.length) {
    const dose = series.doses[target];
    const needed = neededAntigens(series, dose);
    const candidateIndex = pool.findIndex((d, i) => i >= cursor && needed.every((a) => d.antigens.has(a)));
    if (candidateIndex < 0) break;
    const candidate = pool[candidateIndex];
    const skip = shouldSkip(dose.skipRules, 'evaluation', candidate.date, birth, timeline);
    if (skip) {
      results.push({ dose, status: 'skipped', projected: false, skipReason: skip });
      target++;
      continue;
    }
    const lastAny = pool.slice(0, candidateIndex).pop()?.date;
    const w = doseWindow(dose, birth, previous, dated, lastAny);
    let reason: InvalidDose['reason'] | undefined;
    if (w.absMin && compareDates(candidate.date, w.absMin) < 0) {
      const ageMin = dose.age.absMin ?? dose.age.min;
      reason = ageMin && compareDates(candidate.date, addOffset(birth, ageMin)) < 0 ? 'too-young' : 'too-soon';
    } else if (w.expires && compareDates(candidate.date, w.expires) >= 0) {
      reason = 'too-old';
    } else if (!vaccineAllowed(dose, candidate, birth, rules)) {
      reason = 'vaccine-not-allowed';
    }
    cursor = candidateIndex + 1;
    timeline.push({ date: candidate.date, valid: !reason, projected: false, cvx: candidate.cvx });
    if (reason) {
      invalid.push({ administered: candidate, targetDose: dose.doseNumber, reason });
      continue;
    }
    results.push({ dose, status: 'given', administered: candidate, projected: false, ...w });
    dated.set(dose.doseNumber, candidate.date);
    previous = candidate.date;
    if (!dose.recurring) target++;
  }

  // Forecast: project the remaining doses from today. A dose can be given no earlier than
  // today, so each projected dose is assumed on max(due date, today); doses that depend on
  // different earlier doses (e.g. bOPV and IPV lines) can be due at the same time.
  let first = true;
  for (; target < series.doses.length; target++) {
    const dose = series.doses[target];
    if (!dose.forecast) continue;
    const started = results.some((r) => r.status === 'given' || r.status === 'ignored');
    const w = doseWindow(dose, birth, previous, dated, previous);
    // A dose with age criteria only (common in the WHO tables) still follows the previous
    // dose of its series by the general minimum interval of 4 weeks.
    if (!dose.intervals.length && previous && target > 0) {
      const gap = addOffset(previous, DEFAULT_INTERVAL);
      w.earliest = maxDate(w.earliest, gap);
      w.due = maxDate(w.due, gap);
    }
    // Past the childhood cut-off, a pending dose recommended in childhood is not evaluated.
    // It does not count as given, so later doses are computed from the age criteria alone.
    const onTime = w.due ?? w.earliest ?? birth;
    if (childhoodEnds && !dose.recurring && compareDates(onTime, childhoodEnds) < 0) {
      results.push({ dose, status: 'ignored', projected: true });
      continue;
    }
    // A repeating dose (yearly influenza, COVID-19) whose cycle started in childhood is due now.
    if (childhoodEnds && dose.recurring && w.due && compareDates(w.due, childhoodEnds) < 0) {
      w.due = asOf;
      w.overdue = undefined;
    }
    // "As soon as possible" (no age or interval constraint): due now.
    w.due ??= w.earliest ?? asOf;
    const assumed = maxDate(w.due ?? w.earliest ?? asOf, asOf) as IsoDate;
    const skip = shouldSkip(dose.skipRules, 'forecast', assumed, birth, timeline);
    if (skip) {
      results.push({ dose, status: 'skipped', projected: !first, skipReason: skip });
      continue;
    }
    if (w.expires && compareDates(assumed, w.expires) >= 0) {
      results.push({ dose, status: 'expired', projected: !first, ...w });
      // A series whose first dose can no longer be given cannot start at all.
      if (!started && first) {
        series.doses.slice(target + 1).filter((d) => d.forecast).forEach((d) => results.push({ dose: d, status: 'expired', projected: true }));
        break;
      }
      continue;
    }
    let status: DoseStatus = 'upcoming';
    if (w.due && compareDates(asOf, w.due) >= 0) {
      status = w.overdue && compareDates(asOf, w.overdue) >= 0 ? 'overdue' : 'due';
    }
    results.push({ dose, status, projected: !first, ...w, products: productsFor(dose, assumed, birth, rules) });
    dated.set(dose.doseNumber, assumed);
    previous = assumed;
    timeline.push({ date: assumed, valid: true, projected: true });
    first = false;
    if (dose.recurring) break;
  }

  const pending = results.filter((r) => r.status === 'due' || r.status === 'overdue' || r.status === 'upcoming');
  return {
    series,
    doses: results,
    complete: pending.length === 0 && results.some((r) => r.status === 'given'),
    validCount: results.filter((r) => r.status === 'given').length,
    ignoredCount: results.filter((r) => r.status === 'ignored').length,
    invalid,
    next: pending[0],
  };
}

// ---------------------------------------------------------------------------
// Series selection and the whole forecast
// ---------------------------------------------------------------------------

function eligible(series: Series, doc: ScheduleDocument, patient: ForecastPatient, options: ForecastOptions, firstDoseDate: IsoDate | undefined, pastChildhood = false): boolean {
  // Catch-up series compete too: they win only when the routine series can no longer run.
  const kinds = options.kinds ?? ['standard', 'catch-up'];
  if (!kinds.includes(series.kind)) return false;
  const sel = series.selection;
  if (sel.gender && patient.gender && patient.gender !== sel.gender && (patient.gender === 'male' || patient.gender === 'female')) return false;
  if (sel.context) {
    const def = doc.contexts?.find((c) => c.id === sel.context!.id);
    const value = options.contexts?.[sel.context.id] ?? def?.defaultValue;
    if (value !== sel.context.value) return false;
  }
  const start = firstDoseDate ?? options.asOf;
  if (sel.minAgeToStart && !reached(start, patient.birthDate, sel.minAgeToStart)) return false;
  // Past childhood, the routine series stays the reference (its childhood doses are simply
  // not evaluated) instead of switching to a late-start catch-up series.
  if (sel.maxAgeToStart && !(pastChildhood && !firstDoseDate) && reached(start, patient.birthDate, sel.maxAgeToStart)) return false;
  return true;
}

const remaining = (s: SeriesForecast) => s.doses.filter((d) => d.status === 'due' || d.status === 'overdue' || d.status === 'upcoming').length;

/**
 * CDSi-like best series: one that can still run (started or with doses left), then complete,
 * most valid doses, routine over catch-up, the default, fewest doses left and preference.
 */
function better(a: SeriesForecast, b: SeriesForecast): SeriesForecast {
  const score = (s: SeriesForecast) => [
    s.validCount > 0 || s.ignoredCount > 0 || remaining(s) > 0 ? 1 : 0,
    s.complete ? 1 : 0,
    s.validCount,
    s.series.kind === 'standard' ? 1 : 0,
    s.series.isDefault ? 1 : 0,
    -remaining(s),
    -s.series.preference,
  ];
  const sa = score(a), sb = score(b);
  for (let i = 0; i < sa.length; i++) {
    if (sa[i] !== sb[i]) return sa[i] > sb[i] ? a : b;
  }
  return a;
}

export function forecast(
  doc: ScheduleDocument,
  catalog: VaccineCatalog,
  patient: ForecastPatient,
  administered: AdministeredDose[],
  options: ForecastOptions,
): ForecastResult {
  const scopes = options.scopes ?? ['all'];
  const groups = doc.vaccineGroups.filter((g) => scopes.includes(g.recommendationScope ?? 'all'));
  const matched: MatchedDose[] = administered.map((d) => ({ ...d, antigens: antigensForDose(d, doc, catalog, patient.birthDate) }));
  const rules = productRules(catalog);
  const unmatched = matched.filter((d) => !d.antigens.size).map(({ antigens, ...rest }) => rest);

  const byKey = new Map<string, Series[]>();
  for (const series of doc.series) {
    if (!groups.some((g) => g.id === series.vaccineGroup)) continue;
    const key = series.antigens.join('+') + '|' + (series.seriesGroup ?? series.id);
    byKey.set(key, [...(byKey.get(key) ?? []), series]);
  }

  // The childhood cut-off applies only once the patient is past it.
  const cutoff = options.childhoodCutoff ? addOffset(patient.birthDate, options.childhoodCutoff) : undefined;
  const childhoodEnds = cutoff && compareDates(options.asOf, cutoff) >= 0 ? cutoff : undefined;

  const chosen: SeriesForecast[] = [];
  for (const candidates of byKey.values()) {
    const antigens = candidates[0].antigens;
    const firstDose = matched
      .filter((d) => antigens.some((a) => d.antigens.has(a)))
      .map((d) => d.date)
      .sort()[0];
    const results = candidates
      .filter((s) => eligible(s, doc, patient, options, firstDose, !!childhoodEnds))
      .map((s) => evaluateSeries(s, matched, patient, options.asOf, childhoodEnds, rules));
    if (!results.length) continue;
    const best = results.reduce(better);
    // Optional series (no default in the group, e.g. WHO polio birth dose, CDC MenB) show
    // only once the patient has started them.
    if (!best.series.isDefault && !best.validCount && !candidates.some((s) => s.isDefault)) continue;
    // A series made only of childhood doses that are not evaluated does not appear at all.
    if (!best.validCount && best.doses.every((d) => d.status === 'ignored' || d.status === 'skipped')) continue;
    chosen.push(best);
  }

  return {
    source: doc.meta.id,
    asOf: options.asOf,
    patient,
    groups: groups
      .map((g) => ({ vaccineGroup: g, series: chosen.filter((s) => s.series.vaccineGroup === g.id) }))
      .filter((g) => g.series.length),
    unmatched,
  };
}

// ---------------------------------------------------------------------------
// FHIR ImmunizationRecommendation (R4)
// ---------------------------------------------------------------------------

export interface FhirCoding { system?: string; code?: string; display?: string }
export interface FhirCodeableConcept { coding?: FhirCoding[]; text?: string }

export interface ImmunizationRecommendation {
  resourceType: 'ImmunizationRecommendation';
  id?: string;
  patient: { reference: string };
  date: string;
  authority?: { display: string };
  recommendation: {
    vaccineCode?: FhirCodeableConcept[];
    targetDisease?: FhirCodeableConcept;
    forecastStatus: FhirCodeableConcept;
    dateCriterion?: { code: FhirCodeableConcept; value: string }[];
    description?: string;
    series?: string;
    doseNumberPositiveInt?: number;
    seriesDosesPositiveInt?: number;
    supportingImmunization?: { reference: string }[];
  }[];
}

const SNOMED = 'http://snomed.info/sct';
const LOINC = 'http://loinc.org';
const STATUS_SYSTEM = 'http://terminology.hl7.org/CodeSystem/immunization-recommendation-status';
const CRITERIA: [keyof Window, string, string][] = [
  ['earliest', '30981-5', 'Earliest date to give'],
  ['due', '30980-7', 'Date vaccine due'],
  ['overdue', '59778-1', 'Date when overdue for immunization'],
  ['expires', '59777-3', 'Latest date to give immunization'],
];

function forecastStatus(series: SeriesForecast): FhirCodeableConcept {
  const status = series.next?.status;
  if (!series.next) {
    return series.complete
      ? { coding: [{ system: STATUS_SYSTEM, code: 'complete', display: 'Complete' }] }
      : { text: 'No further doses recommended' };
  }
  if (status === 'overdue') return { coding: [{ system: STATUS_SYSTEM, code: 'overdue', display: 'Overdue' }] };
  if (status === 'due') return { coding: [{ system: STATUS_SYSTEM, code: 'due', display: 'Due' }] };
  return { text: 'Not yet due' };
}

/**
 * One recommendation per antigen of each chosen series (R4 allows a single target disease per
 * recommendation), with the next dose's dates and the vaccine the order cart would propose.
 */
export function toImmunizationRecommendation(result: ForecastResult, catalog: VaccineCatalog, patientReference: string): ImmunizationRecommendation {
  const recommendation: ImmunizationRecommendation['recommendation'] = [];
  for (const group of result.groups) {
    for (const series of group.series) {
      const next = series.next;
      const needed = next ? next.dose.antigens ?? series.series.antigens : series.series.antigens;
      const orderable = catalog.orderables
        .filter((o) => o.vaccineGroup === group.vaccineGroup.id && o.sources.includes(result.source) && needed.every((a) => o.antigens.includes(a)))
        .sort((a, b) => a.antigens.length - b.antigens.length)[0];
      const supporting = series.doses.filter((d) => d.administered).map((d) => ({ reference: 'Immunization/' + d.administered!.id }));
      for (const antigenId of needed) {
        const antigen = catalog.antigens.find((a) => a.id === antigenId);
        recommendation.push({
          // Every product that fits the dose (CDSi preferable vaccines), else the default orderable.
          vaccineCode: next?.products?.length
            ? next.products.slice(0, 12).map((code) => ({ coding: [{ system: SNOMED, code, display: catalog.products.find((p) => p.code === code)?.display }] }))
            : orderable ? [{ coding: [{ system: SNOMED, code: orderable.code, display: orderable.display }] }] : undefined,
          targetDisease: antigen ? { coding: [{ system: SNOMED, code: antigen.targetDisease.code, display: antigen.targetDisease.display }] } : undefined,
          forecastStatus: forecastStatus(series),
          dateCriterion: next
            ? CRITERIA.filter(([key]) => next[key as keyof DoseResult]).map(([key, code, display]) => ({
                code: { coding: [{ system: LOINC, code, display }] },
                value: next[key as keyof DoseResult] as string,
              }))
            : undefined,
          description: next ? next.dose.label : undefined,
          series: series.series.name,
          doseNumberPositiveInt: next?.dose.doseNumber,
          seriesDosesPositiveInt: series.series.doses.filter((d) => d.forecast).length,
          supportingImmunization: supporting.length ? supporting : undefined,
        });
      }
    }
  }
  return {
    resourceType: 'ImmunizationRecommendation',
    patient: { reference: patientReference },
    date: result.asOf,
    authority: { display: result.source === 'who-dak' ? 'WHO SMART DAK IMMZ (demo forecast)' : 'CDC CDSi (demo forecast)' },
    recommendation,
  };
}
