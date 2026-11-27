import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { forkJoin, map, Observable, shareReplay } from 'rxjs';

import type { Immunization } from '../../model';
import { toIsoDate } from './immunization-dates';
import {
  AdministeredDose,
  forecast,
  ForecastOptions,
  ForecastPatient,
  ForecastResult,
  ImmunizationRecommendation,
  toImmunizationRecommendation,
} from './immunization-forecast';
import { ScheduleDocument, VaccineCatalog } from './immunization-schedule.model';

export type ScheduleSourceId = 'cdc-cdsi' | 'who-dak';

const ASSETS = 'assets/immunization-schedules/';
const SNOMED = 'http://snomed.info/sct';
const CVX = 'http://hl7.org/fhir/sid/cvx';

/**
 * Loads the generated schedules and the SNOMED CT vaccine catalog (static assets, fetched
 * once and cached) and runs the forecasting engine for a patient's FHIR Immunizations.
 */
@Injectable({ providedIn: 'root' })
export class ImmunizationScheduleService {
  private readonly schedules = new Map<ScheduleSourceId, Observable<ScheduleDocument>>();
  private catalog$?: Observable<VaccineCatalog>;

  constructor(private readonly http: HttpClient) {}

  getSchedule(source: ScheduleSourceId): Observable<ScheduleDocument> {
    let schedule$ = this.schedules.get(source);
    if (!schedule$) {
      schedule$ = this.http.get<ScheduleDocument>(ASSETS + source + '.json').pipe(shareReplay(1));
      this.schedules.set(source, schedule$);
    }
    return schedule$;
  }

  getCatalog(): Observable<VaccineCatalog> {
    this.catalog$ ??= this.http.get<VaccineCatalog>(ASSETS + 'vaccine-catalog.json').pipe(shareReplay(1));
    return this.catalog$;
  }

  /** Completed immunizations with a date, as the engine's administered doses. */
  toAdministeredDoses(immunizations: Immunization[]): AdministeredDose[] {
    const doses: AdministeredDose[] = [];
    for (const imm of immunizations) {
      if (imm.status !== 'completed') continue;
      const date = toIsoDate(imm.occurrenceDateTime) ?? toIsoDate(imm.occurrenceString);
      if (!date) continue;
      const codings = imm.vaccineCode?.coding ?? [];
      const dose: AdministeredDose = { id: imm.id, date };
      const snomed = codings.find((c) => c.system === SNOMED)?.code;
      const cvx = codings.find((c) => c.system === CVX)?.code;
      const display = imm.vaccineCode?.text ?? codings[0]?.display;
      if (snomed) dose.snomedCode = snomed;
      if (cvx) dose.cvx = cvx;
      if (display) dose.display = display;
      doses.push(dose);
    }
    return doses;
  }

  forecastFor(
    source: ScheduleSourceId,
    patientId: string,
    patient: ForecastPatient,
    immunizations: Immunization[],
    options: ForecastOptions,
  ): Observable<{ result: ForecastResult; recommendation: ImmunizationRecommendation; schedule: ScheduleDocument; catalog: VaccineCatalog }> {
    return forkJoin({ schedule: this.getSchedule(source), catalog: this.getCatalog() }).pipe(
      map(({ schedule, catalog }) => {
        const result = forecast(schedule, catalog, patient, this.toAdministeredDoses(immunizations), options);
        return { result, recommendation: toImmunizationRecommendation(result, catalog, 'Patient/' + patientId), schedule, catalog };
      }),
    );
  }
}
