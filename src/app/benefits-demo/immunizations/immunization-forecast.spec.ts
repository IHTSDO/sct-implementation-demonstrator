import { addOffset } from './immunization-dates';
import { forecast, toImmunizationRecommendation } from './immunization-forecast';
import { ScheduleDocument, Series, SeriesDose, VaccineCatalog } from './immunization-schedule.model';

const dose = (doseNumber: number, extra: Partial<SeriesDose>): SeriesDose => ({
  doseNumber,
  label: 'Dose ' + doseNumber,
  age: {},
  intervals: [],
  preferableVaccines: [],
  allowableVaccines: [],
  skipRules: [],
  recurring: false,
  forecast: true,
  ...extra,
});

const measles: Series = {
  id: 'measles-2',
  name: 'Measles 2-dose series',
  vaccineGroup: 'mmr',
  antigens: ['measles'],
  kind: 'standard',
  isDefault: true,
  preference: 1,
  seriesGroup: '1',
  selection: {},
  doses: [
    dose(1, {
      age: { absMin: { months: 12, days: -4 }, min: { months: 12 }, earliestRec: { months: 12 }, latestRec: { months: 16 } },
      // CDSi-style vaccine list: MMR preferred, measles-only not accepted.
      preferableVaccines: [{ vaccineId: '03' }],
      allowableVaccines: [{ vaccineId: '03' }],
    }),
    dose(2, {
      age: { min: { months: 13 }, earliestRec: { years: 4 } },
      intervals: [{ from: 'previous', absMin: { weeks: 4, days: -4 }, min: { weeks: 4 }, earliestRec: { years: 3 } }],
    }),
  ],
  sourceRef: 'test',
};

const rotavirus: Series = {
  id: 'rota-2',
  name: 'Rotavirus 2-dose series',
  vaccineGroup: 'rotavirus',
  antigens: ['rotavirus'],
  kind: 'standard',
  isDefault: true,
  preference: 1,
  seriesGroup: '1',
  selection: {},
  doses: [
    dose(1, { age: { min: { weeks: 6 }, earliestRec: { months: 2 }, max: { weeks: 15 } } }),
    dose(2, { age: { max: { months: 8 } }, intervals: [{ from: 'previous', min: { weeks: 4 }, earliestRec: { weeks: 8 } }] }),
  ],
  sourceRef: 'test',
};

const doc: ScheduleDocument = {
  meta: { id: 'test', title: 'Test', publisher: 'Test', sourceVersion: '1', sourceUrl: '', license: '', attribution: '', importedAt: '', importer: '' },
  antigens: [{ id: 'measles', name: 'Measles' }, { id: 'rotavirus', name: 'Rotavirus' }],
  vaccineGroups: [
    { id: 'mmr', name: 'MMR', antigens: ['measles'], displayOrder: 1 },
    { id: 'rotavirus', name: 'Rotavirus', antigens: ['rotavirus'], displayOrder: 2 },
  ],
  vaccines: [],
  series: [measles, rotavirus],
};

const catalog: VaccineCatalog = {
  meta: { title: '', snomedVersion: '', terminologyServer: '', whoImmunizationsIgVersion: '', builtAt: '', builder: '', notes: [] },
  antigens: [{
    id: 'measles', name: 'Measles', vaccineEcl: '<<836382004', productCount: 1, icd11: [],
    vaccineGrouper: { system: 'http://snomed.info/sct', code: '836382004' },
    targetDisease: { system: 'http://snomed.info/sct', code: '14189004', display: 'Measles' },
  }],
  products: [
    { code: '871831003', display: 'MMR', antigens: ['measles', 'mumps', 'rubella'] },
    { code: '1081000221109', display: 'Rotavirus', antigens: ['rotavirus'] },
    { code: '871765008', display: 'Measles only', antigens: ['measles'] },
    { code: '836382004', display: 'Measles antigen-containing vaccine product', antigens: ['measles'], grouper: true },
  ],
  cvx: [
    { cvx: '03', name: 'MMR', specificity: 1, products: [{ code: '871831003', exact: true }] },
    { cvx: '05', name: 'measles', specificity: 1, products: [{ code: '871765008', exact: true }, { code: '836382004', exact: true }] },
  ],
  orderables: [{
    code: '871831003', display: 'MMR', antigens: ['measles', 'mumps', 'rubella'], vaccineGroup: 'mmr', sources: ['test'],
    administration: { system: 'http://snomed.info/sct', code: '38598009', display: 'Administration of measles and mumps and rubella vaccine' },
  }],
  unassignedProducts: [],
  whoSnomedCrossCheck: [],
};

describe('immunization dates', () => {
  it('adds months the CDSi way, rolling a missing day to the first of the next month', () => {
    expect(addOffset('2026-03-31', { months: 1 })).toBe('2026-05-01');
    expect(addOffset('2026-01-15', { months: 12, days: -4 })).toBe('2027-01-11');
    expect(addOffset('2026-01-15', { weeks: 6 })).toBe('2026-02-26');
  });
});

describe('immunization forecast', () => {
  const patient = { birthDate: '2024-01-15' };

  it('counts a combined vaccine for each antigen it contains and projects the next dose', () => {
    const result = forecast(doc, catalog, patient, [{ id: 'i1', date: '2025-01-20', snomedCode: '871831003' }], { asOf: '2026-01-01' });
    const series = result.groups.find((g) => g.vaccineGroup.id === 'mmr')!.series[0];
    expect(series.doses[0].status).toBe('given');
    expect(series.next?.dose.doseNumber).toBe(2);
    // Later of age 4 years (2028-01-15) and 3 years after dose 1 (2028-01-20).
    expect(series.next?.due).toBe('2028-01-20');
    expect(series.next?.status).toBe('upcoming');
  });

  it('rejects a dose given before the absolute minimum age', () => {
    const result = forecast(doc, catalog, patient, [{ id: 'i1', date: '2024-11-01', snomedCode: '871831003' }], { asOf: '2026-01-01' });
    const series = result.groups.find((g) => g.vaccineGroup.id === 'mmr')!.series[0];
    expect(series.invalid[0].reason).toBe('too-young');
    expect(series.next?.dose.doseNumber).toBe(1);
    expect(series.next?.status).toBe('overdue');
  });

  it('marks a series expired when its first dose can no longer be given', () => {
    const result = forecast(doc, catalog, patient, [], { asOf: '2024-08-01' });
    const series = result.groups.find((g) => g.vaccineGroup.id === 'rotavirus')!.series[0];
    expect(series.doses.map((d) => d.status)).toEqual(['expired', 'expired']);
    expect(series.next).toBeUndefined();
  });

  it('does not evaluate childhood doses once the patient is past the childhood cut-off', () => {
    const adult = { birthDate: '1980-03-10' };
    const options = { asOf: '2026-01-01', childhoodCutoff: { years: 19 } };
    const result = forecast(doc, catalog, adult, [], options);
    expect(result.groups.length).toBe(0);
    // A recorded dose is still evaluated.
    const recorded = forecast(doc, catalog, adult, [{ id: 'i1', date: '1981-04-01', snomedCode: '871831003' }], options);
    const series = recorded.groups.find((g) => g.vaccineGroup.id === 'mmr')!.series[0];
    expect(series.doses.map((d) => d.status)).toEqual(['given', 'ignored']);
  });

  it('applies the schedule vaccine list: a product of a type the dose does not accept is not valid', () => {
    const measlesOnly = forecast(doc, catalog, patient, [{ id: 'i1', date: '2025-01-20', snomedCode: '871765008' }], { asOf: '2026-01-01' });
    const series = measlesOnly.groups.find((g) => g.vaccineGroup.id === 'mmr')!.series[0];
    expect(series.invalid[0].reason).toBe('vaccine-not-allowed');
    // A grouper only says which antigens: judged by antigens, so it counts.
    const grouper = forecast(doc, catalog, patient, [{ id: 'i2', date: '2025-01-20', snomedCode: '836382004' }], { asOf: '2026-01-01' });
    expect(grouper.groups.find((g) => g.vaccineGroup.id === 'mmr')!.series[0].doses[0].status).toBe('given');
  });

  it('lists the products that fit a pending dose and puts them in the recommendation', () => {
    const result = forecast(doc, catalog, patient, [], { asOf: '2025-02-01' });
    const series = result.groups.find((g) => g.vaccineGroup.id === 'mmr')!.series[0];
    expect(series.next?.products).toEqual(['871831003']);
  });

  it('builds a FHIR ImmunizationRecommendation with SNOMED CT vaccine and disease', () => {
    const result = forecast(doc, catalog, patient, [], { asOf: '2025-02-01' });
    const rec = toImmunizationRecommendation(result, catalog, 'Patient/p1');
    const measlesRec = rec.recommendation.find((r) => r.targetDisease?.coding?.[0]?.code === '14189004')!;
    expect(measlesRec.vaccineCode?.[0].coding?.[0].code).toBe('871831003');
    expect(measlesRec.forecastStatus.coding?.[0].code).toBe('due');
    expect(measlesRec.dateCriterion?.find((c) => c.code.coding?.[0].code === '30980-7')?.value).toBe('2025-01-15');
  });
});
