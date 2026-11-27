import { Component, EventEmitter, Input, OnChanges, OnDestroy, OnInit, Output, SimpleChanges } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { TranslocoService } from '@jsverse/transloco';
import { Subscription } from 'rxjs';

import type { Immunization, MedicationRequest, Patient } from '../../../model';
import { PatientService } from '../../../services/patient.service';
import { addOffset, compareDates, IsoDate, toIsoDate } from '../immunization-dates';
import { AdministeredDose, DoseResult, ForecastResult, InvalidDose, productRules, ProductRules } from '../immunization-forecast';
import { CatalogProduct, VaccineCatalog } from '../immunization-schedule.model';
import { ImmunizationScheduleService, ScheduleSourceId } from '../immunization-schedule.service';
import { VaccineTerminologyDialogComponent, VaccineTerminologyDialogData } from '../vaccine-terminology-dialog/vaccine-terminology-dialog.component';

type ImmunizationView = 'list' | 'calendar';
export type CalendarZoom = 'infant' | 'child' | 'adult' | 'life';
type RowStatus = DoseResult['status'] | 'invalid';

/** One line of the record: a dose given, pending or closed, merged across antigens of a vaccine group. */
export interface DoseRow {
  key: string;
  groupId: string;
  antigens: string[];
  doseNumber: number;
  doseCount: number;
  recurring: boolean;
  sourceLabel: string;
  seriesName: string;
  status: RowStatus;
  /** Given date for given doses, due date for pending ones. */
  date?: IsoDate;
  earliest?: IsoDate;
  overdue?: IsoDate;
  expires?: IsoDate;
  administered?: AdministeredDose;
  invalidReason?: InvalidDose['reason'];
  ordered: boolean;
  /** Products that fit this pending dose (CDSi preferable vaccines); empty when the schedule names none. */
  products?: string[];
}

export interface CartLine {
  key: string;
  /** The product that will be ordered (the user's pick, else the suggestion). */
  product?: CatalogProduct;
  /** Products that fit every dose of the line, for the user to choose from. */
  options: CatalogProduct[];
  rows: DoseRow[];
}

interface VaccineOrder {
  id: string;
  date: string;
  /** When the order was placed (authoredOn), used to list the newest first. */
  createdAt: string;
  requests: MedicationRequest[];
}

interface CalendarDot {
  row: DoseRow;
  x: number;
  lane: number;
}

interface CalendarRow {
  groupId: string;
  dots: CalendarDot[];
  /** Track height in px, so stacked doses never spill into the next row. */
  height: number;
}

const SNOMED = 'http://snomed.info/sct';
/** Identifies vaccine orders: MedicationRequests placed together share this groupIdentifier system. */
const ORDER_GROUP_SYSTEM = 'urn:sct-demonstrator:vaccine-order';
const PENDING: RowStatus[] = ['due', 'overdue', 'upcoming'];
const YEAR = 365.25;
const MONTH = YEAR / 12;
/** Age at which childhood doses stop being evaluated for an adult (CDC adult schedule starts at 19). */
const CHILDHOOD_CUTOFF_YEARS = 19;

type Tick = { days: number; months?: number; years?: number };
const m = (n: number): Tick => ({ days: n * MONTH, months: n });
const y = (n: number): Tick => ({ days: n * YEAR, years: n });

/**
 * Age axes per life stage, following how published schedules are laid out: the CDC child and
 * adolescent schedule (birth to 18 years, month columns first) and the adult schedule (19+,
 * in bands 19-26, 27-49, 50-64, 65+). Each axis is a piecewise scale of [age in days, x %].
 */
const ZOOMS: Record<CalendarZoom, { axis: [number, number][]; ticks: Tick[] }> = {
  infant: {
    axis: [[0, 0], [24 * MONTH, 100]],
    ticks: [{ days: 0 }, m(1), m(2), m(4), m(6), m(9), m(12), m(15), m(18), m(24)],
  },
  child: {
    axis: [[0, 0], [2 * YEAR, 45], [7 * YEAR, 64], [19 * YEAR, 100]],
    ticks: [{ days: 0 }, m(2), m(4), m(6), m(12), m(18), y(2), y(4), y(7), y(11), y(13), y(16), y(18)],
  },
  adult: {
    axis: [[18 * YEAR, 0], [90 * YEAR, 100]],
    ticks: [y(19), y(27), y(50), y(65), y(75), y(90)],
  },
  life: {
    axis: [[0, 0], [2 * YEAR, 30], [19 * YEAR, 60], [90 * YEAR, 100]],
    ticks: [{ days: 0 }, m(6), m(12), y(2), y(6), y(11), y(16), y(19), y(27), y(50), y(65), y(90)],
  },
};

/**
 * Immunizations module of the clinical record: the patient's given and recommended vaccines
 * as a list or an age calendar, computed from the WHO or CDC schedule, plus an order cart
 * that turns the indicated doses into one vaccine order (MedicationRequests sharing a
 * groupIdentifier). The view and schedule come from the URL (`view`, `schedule`).
 */
@Component({
  selector: 'app-immunizations-record',
  templateUrl: './immunizations-record.component.html',
  styleUrls: ['./immunizations-record.component.css'],
  standalone: false,
})
export class ImmunizationsRecordComponent implements OnInit, OnChanges, OnDestroy {
  @Input() patient: Patient | null = null;
  @Input() immunizations: Immunization[] = [];
  @Output() immunizationRecorded = new EventEmitter<Immunization>();
  /** Past doses the user marked as already given, without details. */
  @Output() immunizationsRecorded = new EventEmitter<Immunization[]>();
  @Output() ordersChanged = new EventEmitter<void>();

  view: ImmunizationView = 'calendar';
  source: ScheduleSourceId = 'cdc-cdsi';
  readonly sources: ScheduleSourceId[] = ['cdc-cdsi', 'who-dak'];
  zoom: CalendarZoom = 'child';
  readonly zooms: CalendarZoom[] = ['infant', 'child', 'adult', 'life'];
  /** Calendar doses that fall outside the selected life stage. */
  hiddenByZoom = 0;

  loading = false;
  error = false;
  today: IsoDate = new Date().toISOString().slice(0, 10);
  orderDate: IsoDate = this.today;

  result: ForecastResult | null = null;
  catalog: VaccineCatalog | null = null;
  rows: DoseRow[] = [];
  now: DoseRow[] = [];
  upcoming: DoseRow[] = [];
  later: DoseRow[] = [];
  given: DoseRow[] = [];
  closed: DoseRow[] = [];
  unmatched: AdministeredDose[] = [];
  orders: VaccineOrder[] = [];

  calendarRows: CalendarRow[] = [];
  ticks: { x: number; months?: number; years?: number }[] = [];
  todayX: number | null = null;

  selected = new Set<string>();
  cart: CartLine[] = [];
  /** Product picked by the user per cart line (line key -> SNOMED CT code). */
  private choices = new Map<string, string>();
  /** True while the user picks products for past doses before recording them as given. */
  historyMode = false;
  /** Product picked per past dose ('' = not known). */
  historyChoices = new Map<string, string>();
  private rules?: ProductRules;

  private subscriptions: Subscription[] = [];
  private forecastSub?: Subscription;

  constructor(
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly schedules: ImmunizationScheduleService,
    private readonly patientService: PatientService,
    private readonly snackBar: MatSnackBar,
    private readonly dialog: MatDialog,
    private readonly transloco: TranslocoService,
  ) {}

  ngOnInit(): void {
    this.subscriptions.push(
      this.route.queryParamMap.subscribe((params) => {
        const view = params.get('view') === 'list' ? 'list' : 'calendar';
        const source = params.get('schedule') === 'who-dak' ? 'who-dak' : 'cdc-cdsi';
        const zoomParam = params.get('zoom') as CalendarZoom | null;
        const zoom = zoomParam && this.zooms.includes(zoomParam) ? zoomParam : this.defaultZoom();
        const sourceChanged = source !== this.source;
        const zoomChanged = zoom !== this.zoom;
        this.view = view;
        this.source = source;
        this.zoom = zoom;
        if (sourceChanged || !this.result) {
          this.selected.clear();
          this.refresh();
        } else if (zoomChanged) {
          this.buildCalendar();
        }
      }),
    );
  }

  ngOnChanges(changes: SimpleChanges): void {
    if ((changes['patient'] && !changes['patient'].firstChange) || (changes['immunizations'] && !changes['immunizations'].firstChange)) {
      this.refresh();
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.forEach((s) => s.unsubscribe());
    this.forecastSub?.unsubscribe();
  }

  // -------------------------------------------------------------------------
  // URL-driven state
  // -------------------------------------------------------------------------

  setView(view: ImmunizationView): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { view }, queryParamsHandling: 'merge' });
  }

  setSource(source: ScheduleSourceId): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { schedule: source }, queryParamsHandling: 'merge' });
  }

  setZoom(zoom: CalendarZoom): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { zoom }, queryParamsHandling: 'merge' });
  }

  /** The life stage the patient is in: infant up to 2 years, child up to 18, adult after. */
  private defaultZoom(): CalendarZoom {
    const birth = this.birthDate;
    if (!birth) return 'child';
    const years = this.ageDays(this.today) / YEAR;
    return years < 2 ? 'infant' : years < CHILDHOOD_CUTOFF_YEARS ? 'child' : 'adult';
  }

  /** Adults are not evaluated for childhood vaccines. */
  get pastChildhood(): boolean {
    return !!this.birthDate && this.ageDays(this.today) >= CHILDHOOD_CUTOFF_YEARS * YEAR;
  }

  // -------------------------------------------------------------------------
  // Forecast
  // -------------------------------------------------------------------------

  get birthDate(): IsoDate | undefined {
    return toIsoDate(this.patient?.birthDate);
  }

  refresh(): void {
    this.forecastSub?.unsubscribe();
    this.loadOrders();
    const birthDate = this.birthDate;
    if (!this.patient || !birthDate) {
      this.result = null;
      this.rows = [];
      this.splitRows();
      return;
    }
    this.loading = true;
    this.error = false;
    const gender = this.patient.gender === 'male' || this.patient.gender === 'female' ? this.patient.gender : undefined;
    this.forecastSub = this.schedules
      .forecastFor(this.source, this.patient.id, { birthDate, gender }, this.immunizations, { asOf: this.today, childhoodCutoff: { years: CHILDHOOD_CUTOFF_YEARS } })
      .subscribe({
        next: ({ result, catalog }) => {
          this.result = result;
          if (catalog !== this.catalog) this.rules = productRules(catalog);
          this.catalog = catalog;
          this.unmatched = result.unmatched;
          this.rows = this.buildRows(result);
          this.markOrdered();
          this.splitRows();
          this.buildCalendar();
          this.rebuildCart();
          this.loading = false;
        },
        error: (err) => {
          console.error('Immunization forecast failed:', err);
          this.loading = false;
          this.error = true;
        },
      });
  }

  private buildRows(result: ForecastResult): DoseRow[] {
    const rows = new Map<string, DoseRow>();
    const fullyExpired = (sf: ForecastResult['groups'][number]['series'][number]) =>
      sf.doses.length > 0 && sf.doses.every((d) => d.status === 'expired' || d.status === 'skipped');
    for (const group of result.groups) {
      // A series that can no longer start is shown once, and not at all when another series
      // of the same vaccine group still applies (e.g. the hepatitis B birth dose).
      const othersApply = group.series.some((sf) => !fullyExpired(sf));
      for (const sf of group.series) {
        const forecastDoses = sf.series.doses.filter((d) => d.forecast);
        // Number doses among those that apply to this patient, so a catch-up that skips the
        // infant doses reads "dose 1 of 4", not "dose 6 of 10".
        const applicable = sf.doses.filter((d) => d.status !== 'skipped' && d.status !== 'ignored');
        const expiredSeries = fullyExpired(sf);
        if (expiredSeries && othersApply) continue;
        let expiredShown = false;
        for (const dr of sf.doses) {
          if (dr.status === 'skipped' || dr.status === 'ignored') continue;
          if (dr.status === 'expired' && expiredSeries) {
            if (expiredShown) continue;
            expiredShown = true;
          }
          const antigens = dr.dose.antigens ?? sf.series.antigens;
          const date = dr.administered?.date ?? dr.due ?? dr.earliest;
          const key = [group.vaccineGroup.id, dr.status, dr.administered?.id ?? date ?? dr.dose.doseNumber].join('|');
          const existing = rows.get(key);
          if (existing) {
            antigens.forEach((a) => { if (!existing.antigens.includes(a)) existing.antigens.push(a); });
            // One shot covers the merged doses: keep the products every one of them accepts.
            if (dr.products?.length) {
              existing.products = existing.products?.length ? existing.products.filter((c) => dr.products!.includes(c)) : [...dr.products];
            }
            continue;
          }
          rows.set(key, {
            key,
            groupId: group.vaccineGroup.id,
            antigens: [...antigens],
            doseNumber: applicable.indexOf(dr) + 1,
            doseCount: applicable.length,
            recurring: dr.dose.recurring,
            sourceLabel: dr.dose.label,
            seriesName: sf.series.name,
            status: dr.status,
            date,
            earliest: dr.earliest,
            overdue: dr.overdue,
            expires: dr.expires,
            administered: dr.administered,
            ordered: false,
            products: dr.products?.length ? [...dr.products] : undefined,
          });
        }
        for (const inv of sf.invalid) {
          const key = 'invalid|' + inv.administered.id;
          if (rows.has(key)) continue;
          rows.set(key, {
            key,
            groupId: group.vaccineGroup.id,
            antigens: [...sf.series.antigens],
            doseNumber: inv.targetDose,
            doseCount: forecastDoses.length,
            recurring: false,
            sourceLabel: '',
            seriesName: sf.series.name,
            status: 'invalid',
            date: inv.administered.date,
            administered: inv.administered,
            invalidReason: inv.reason,
            ordered: false,
          });
        }
      }
    }
    return [...rows.values()];
  }

  private splitRows(): void {
    const byDate = (a: DoseRow, b: DoseRow) => compareDates(a.date ?? '', b.date ?? '');
    const horizon = addOffset(this.today, { months: 12 });
    this.now = this.rows.filter((r) => r.status === 'due' || r.status === 'overdue').sort(byDate);
    this.upcoming = this.rows.filter((r) => r.status === 'upcoming' && compareDates(r.date ?? '', horizon) <= 0).sort(byDate);
    this.later = this.rows.filter((r) => r.status === 'upcoming' && compareDates(r.date ?? '', horizon) > 0).sort(byDate);
    this.given = this.rows.filter((r) => r.status === 'given' || r.status === 'invalid').sort((a, b) => byDate(b, a));
    this.closed = this.rows.filter((r) => r.status === 'expired');
  }

  // -------------------------------------------------------------------------
  // Calendar
  // -------------------------------------------------------------------------

  private ageDays(date: IsoDate): number {
    return (Date.parse(date) - Date.parse(this.birthDate!)) / 86_400_000;
  }

  /** Position on the selected life-stage axis in %, or null when the age falls outside it. */
  private axisX(days: number): number | null {
    const axis = ZOOMS[this.zoom].axis;
    if (days < axis[0][0] - 1 || days > axis[axis.length - 1][0] + 1) return null;
    for (let i = 1; i < axis.length; i++) {
      const [d0, x0] = axis[i - 1], [d1, x1] = axis[i];
      if (days <= d1) return x0 + ((Math.max(days, d0) - d0) / (d1 - d0)) * (x1 - x0);
    }
    return 100;
  }

  private buildCalendar(): void {
    if (!this.result || !this.birthDate) {
      this.calendarRows = [];
      return;
    }
    this.ticks = ZOOMS[this.zoom].ticks.map((t) => ({ x: this.axisX(t.days) ?? 0, months: t.months, years: t.years }));
    this.todayX = this.axisX(this.ageDays(this.today));
    let hidden = 0;
    this.calendarRows = this.result.groups.map((group) => {
      const candidates = this.rows.filter((r) => r.groupId === group.vaccineGroup.id && r.date && r.status !== 'invalid');
      const dots = candidates
        .map((row) => ({ row, x: this.axisX(this.ageDays(row.date!)), lane: 0 }))
        .filter((d): d is CalendarDot => d.x !== null)
        .sort((a, b) => a.x - b.x);
      hidden += candidates.length - dots.length;
      // Doses that would overlap move to a second or third lane.
      dots.forEach((dot, i) => {
        const close = dots.slice(0, i).filter((other) => Math.abs(other.x - dot.x) < 2.6);
        const used = new Set(close.map((c) => c.lane));
        while (used.has(dot.lane)) dot.lane++;
      });
      const lanes = dots.reduce((max, d) => Math.max(max, d.lane + 1), 1);
      return { groupId: group.vaccineGroup.id, dots, height: 22 + lanes * 24 };
    }).filter((row) => row.dots.length);
    this.hiddenByZoom = hidden;
  }

  // -------------------------------------------------------------------------
  // Orders and cart
  // -------------------------------------------------------------------------

  isPending(row: DoseRow): boolean {
    return PENDING.includes(row.status);
  }

  toggle(row: DoseRow): void {
    if (!this.isPending(row)) return;
    if (this.selected.has(row.key)) this.selected.delete(row.key);
    else this.selected.add(row.key);
    this.rebuildCart();
  }

  addIndicated(): void {
    this.now.filter((r) => !r.ordered).forEach((r) => this.selected.add(r.key));
    this.rebuildCart();
  }

  clearCart(): void {
    this.selected.clear();
    this.rebuildCart();
  }

  removeLine(line: CartLine): void {
    line.rows.forEach((r) => this.selected.delete(r.key));
    this.rebuildCart();
  }

  /** Selected doses that were due in the past: they can be recorded as already given. */
  get selectedPast(): DoseRow[] {
    return this.rows.filter((r) => this.selected.has(r.key) && r.date && compareDates(r.date, this.today) <= 0);
  }

  private product(code: string): CatalogProduct | undefined {
    return this.catalog?.products.find((p) => p.code === code);
  }

  private sameAntigens(product: CatalogProduct, antigens: string[]): boolean {
    return product.antigens.length === new Set(antigens).size && antigens.every((a) => product.antigens.includes(a));
  }

  /**
   * Vaccine for a past dose whose product is not known: the product with exactly these antigens
   * that says the least (it can stand for the most vaccine types, so no product rule rejects
   * it), else the antigen's grouper, else the smallest orderable covering the antigens.
   */
  private unknownVaccine(row: DoseRow): CatalogProduct | undefined {
    const generic = (this.catalog?.products ?? [])
      .filter((p) => !p.grouper && this.sameAntigens(p, row.antigens))
      .sort((a, b) => (this.rules?.productToCvx.get(b.code)?.size ?? 0) - (this.rules?.productToCvx.get(a.code)?.size ?? 0) || a.display.length - b.display.length)[0];
    if (generic) return generic;
    if (row.antigens.length === 1) {
      const grouper = this.catalog?.antigens.find((a) => a.id === row.antigens[0])?.vaccineGrouper;
      if (grouper) return this.product(grouper.code) ?? { code: grouper.code, display: grouper.display ?? grouper.code, antigens: row.antigens };
    }
    return (this.catalog?.orderables ?? [])
      .filter((o) => row.antigens.every((a) => o.antigens.includes(a)))
      .sort((a, b) => a.antigens.length - b.antigens.length)[0];
  }

  /** Products the user can pick for a past dose: those the schedule accepts, else any product with these antigens. */
  historyOptions(row: DoseRow): CatalogProduct[] {
    const listed = (row.products ?? []).map((c) => this.product(c)).filter((p): p is CatalogProduct => !!p);
    const pool = listed.length
      ? listed
      : (this.catalog?.products ?? []).filter((p) => !p.grouper && row.antigens.every((a) => p.antigens.includes(a)));
    return [...pool].sort((a, b) => a.antigens.length - b.antigens.length || a.display.localeCompare(b.display)).slice(0, 40);
  }

  /** Past doses being recorded, each with the products the user can pick. */
  historyRows: { row: DoseRow; options: CatalogProduct[] }[] = [];

  startHistory(): void {
    this.historyRows = this.selectedPast.map((row) => ({ row, options: this.historyOptions(row) }));
    this.historyChoices = new Map(this.historyRows.map(({ row }) => [row.key, '']));
    this.historyMode = true;
  }

  cancelHistory(): void {
    this.historyMode = false;
  }

  /**
   * Records the selected past doses as given on their recommended date, with the product the
   * user picked or, when it is not known, a generic one. The source is not primary and a note
   * says how it was recorded.
   */
  recordSelectedAsGiven(): void {
    if (!this.patient) return;
    const recorded = new Date().toISOString();
    const immunizations: Immunization[] = [];
    this.selectedPast.forEach((row, index) => {
      const picked = this.historyChoices.get(row.key);
      const vaccine = picked ? this.product(picked) : this.unknownVaccine(row);
      if (!vaccine) return;
      const note = this.transloco.translate(picked
        ? 'benefitsDemo.immunizationsRecord.labels.historicalNoteProduct'
        : 'benefitsDemo.immunizationsRecord.labels.historicalNote');
      immunizations.push({
        resourceType: 'Immunization',
        id: 'imm-hist-' + Date.now().toString(36) + '-' + index,
        status: 'completed',
        vaccineCode: { coding: [{ system: SNOMED, code: vaccine.code, display: vaccine.display }], text: vaccine.display },
        patient: { reference: 'Patient/' + this.patient!.id },
        occurrenceDateTime: row.date!,
        recorded,
        primarySource: false,
        note: [{ text: note }],
      });
      this.selected.delete(row.key);
    });
    this.historyMode = false;
    if (!immunizations.length) return;
    this.immunizationsRecorded.emit(immunizations);
    this.rebuildCart();
    this.snackBar.open(
      this.transloco.translate('benefitsDemo.immunizationsRecord.messages.historicalRecorded', { count: immunizations.length }),
      this.transloco.translate('benefitsDemo.clinicalRecord.actions.close'),
      { duration: 3500, horizontalPosition: 'center', verticalPosition: 'top' },
    );
  }

  get indicatedNotOrdered(): number {
    return this.now.filter((r) => !r.ordered && !this.selected.has(r.key)).length;
  }

  /**
   * Groups the selected doses into products. A combination vaccine is used when every
   * antigen it contains is due among the selected doses, so nothing extra is given; a dose
   * no such product covers falls back to its own group's product.
   */
  /** Picks a product for a cart line from its options. */
  chooseProduct(line: CartLine, code: string): void {
    this.choices.set(line.key, code);
    line.product = line.options.find((o) => o.code === code) ?? line.product;
  }

  /**
   * Products that fit every dose of a line. With CDSi vaccine lists: the products all its doses
   * accept and that cover the line's antigens without adding others. Without lists (WHO): the
   * products with the same antigens as the suggestion.
   */
  private lineOptions(rows: DoseRow[], suggestion?: CatalogProduct): CatalogProduct[] {
    const antigens = [...new Set(rows.flatMap((r) => r.antigens))];
    const listed = rows.filter((r) => r.products?.length);
    let codes: string[];
    if (listed.length) {
      codes = listed.reduce((acc, r) => acc.filter((c) => r.products!.includes(c)), [...listed[0].products!]);
    } else {
      const target = suggestion?.antigens ?? antigens;
      codes = (this.catalog?.products ?? []).filter((p) => !p.grouper && this.sameAntigens(p, target)).map((p) => p.code);
    }
    const options = codes
      .map((c) => this.product(c))
      .filter((p): p is CatalogProduct => !!p && antigens.every((a) => p.antigens.includes(a)) && p.antigens.every((a) => antigens.includes(a)));
    if (suggestion && !options.some((o) => o.code === suggestion.code) && !listed.length) options.unshift(suggestion);
    return options;
  }

  private rebuildCart(): void {
    const products = (this.catalog?.orderables ?? []).filter((o) => o.sources.includes(this.source));
    let remaining = this.rows.filter((r) => this.selected.has(r.key));
    const lines: CartLine[] = [];
    while (remaining.length) {
      const wanted = new Set(remaining.flatMap((r) => r.antigens));
      const scored = products
        .filter((p) => p.antigens.every((a) => wanted.has(a)))
        .map((p) => ({ p, rows: remaining.filter((r) => r.antigens.every((a) => p.antigens.includes(a))) }))
        .filter((s) => s.rows.length)
        .sort((a, b) => b.rows.length - a.rows.length || b.p.antigens.length - a.p.antigens.length);
      let suggestion: CatalogProduct | undefined;
      let rows: DoseRow[];
      if (scored.length) {
        suggestion = scored[0].p;
        rows = scored[0].rows;
      } else {
        const row = remaining[0];
        suggestion = products
          .filter((p) => p.vaccineGroup === row.groupId && row.antigens.every((a) => p.antigens.includes(a)))
          .sort((a, b) => a.antigens.length - b.antigens.length)[0];
        rows = [row];
      }
      const key = rows.map((r) => r.key).sort().join(',');
      const options = this.lineOptions(rows, suggestion);
      const chosen = this.choices.get(key);
      const product = options.find((o) => o.code === chosen)
        ?? options.find((o) => o.code === suggestion?.code)
        ?? options[0]
        ?? suggestion;
      const line: CartLine = { key, product, options, rows };
      lines.push(line);
      remaining = remaining.filter((r) => !line.rows.includes(r));
    }
    this.cart = lines;
  }

  private isVaccineOrder(request: MedicationRequest): boolean {
    return request.groupIdentifier?.system === ORDER_GROUP_SYSTEM;
  }

  /** The planned administration date of a vaccine request. */
  requestDate(request: MedicationRequest): string {
    return request.dosageInstruction?.[0]?.timing?.event?.[0] ?? request.authoredOn ?? '';
  }

  private loadOrders(): void {
    if (!this.patient) {
      this.orders = [];
      return;
    }
    const requests = this.patientService.getPatientMedicationRequests(this.patient.id).filter((r) => this.isVaccineOrder(r));
    const groups = new Map<string, VaccineOrder>();
    for (const request of requests) {
      const id = request.groupIdentifier?.value ?? request.id;
      const order = groups.get(id) ?? { id, date: this.requestDate(request), createdAt: request.authoredOn ?? '', requests: [] };
      order.requests.push(request);
      groups.set(id, order);
    }
    // Newest order first: by when it was placed, then by administration date.
    this.orders = [...groups.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || compareDates(b.date, a.date));
  }

  private markOrdered(): void {
    const active = this.orders.flatMap((o) => o.requests).filter((r) => r.status === 'active');
    const antigensOf = (request: MedicationRequest) => {
      const code = request.medicationCodeableConcept?.coding?.[0]?.code;
      return this.catalog?.products.find((p) => p.code === code)?.antigens ?? [];
    };
    // Each ordered vaccine covers the earliest pending dose of each antigen it contains.
    this.rows.forEach((row) => (row.ordered = false));
    const pending = this.rows.filter((r) => this.isPending(r)).sort((a, b) => compareDates(a.date ?? '', b.date ?? ''));
    for (const request of active) {
      const covered = new Set(antigensOf(request));
      for (const row of pending) {
        if (row.ordered || !row.antigens.every((a) => covered.has(a))) continue;
        row.ordered = true;
        row.antigens.forEach((a) => covered.delete(a));
      }
    }
  }

  /**
   * One MedicationRequest per vaccine, sharing a groupIdentifier: the vaccine product is the
   * medication (intent "order"), the planned date goes in the dosage timing, and basedOn names
   * the forecast that recommended it.
   */
  createOrder(): void {
    if (!this.patient) return;
    const lines = this.cart.filter((line) => line.product);
    if (!lines.length) return;
    const group = 'VO-' + Date.now().toString(36).toUpperCase();
    const authoredOn = new Date().toISOString();
    let created = 0;
    lines.forEach((line, index) => {
      const product = line.product!;
      const diseases = [...new Set(line.rows.flatMap((r) => r.antigens))]
        .map((a) => this.catalog?.antigens.find((x) => x.id === a)?.targetDisease)
        .filter((c): c is NonNullable<typeof c> => !!c);
      const request: MedicationRequest = {
        resourceType: 'MedicationRequest',
        id: group.toLowerCase() + '-' + (index + 1),
        status: 'active',
        intent: 'order',
        medicationCodeableConcept: { coding: [{ system: SNOMED, code: product.code, display: product.display }], text: product.display },
        subject: { reference: 'Patient/' + this.patient!.id, display: this.patient!.name?.[0]?.text },
        authoredOn,
        groupIdentifier: { system: ORDER_GROUP_SYSTEM, value: group },
        basedOn: [{ display: 'Immunization forecast: ' + this.sourceName(this.source) }],
        reasonCode: diseases.map((d) => ({ coding: [{ system: d.system, code: d.code, display: d.display }] })),
        dosageInstruction: [{
          text: line.rows.map((r) => this.groupName(r.groupId) + ' · ' + this.doseText(r)).join('; '),
          timing: { event: [this.orderDate] },
        }],
      };
      if (this.patientService.addPatientMedicationRequest(this.patient!.id, request)) created++;
    });
    // A vaccine already pending in another order for the same date is not added twice: say so.
    const skipped = this.cart.length - created;
    const message = !created
      ? 'benefitsDemo.immunizationsRecord.messages.orderNotCreated'
      : skipped
        ? 'benefitsDemo.immunizationsRecord.messages.orderPartial'
        : 'benefitsDemo.immunizationsRecord.messages.orderCreated';
    this.snackBar.open(
      this.transloco.translate(message, { count: created, skipped }),
      this.transloco.translate('benefitsDemo.clinicalRecord.actions.close'),
      { duration: skipped ? 6000 : 3500, horizontalPosition: 'center', verticalPosition: 'top', panelClass: skipped ? ['warning-snackbar'] : [] },
    );
    this.selected.clear();
    this.loadOrders();
    this.markOrdered();
    this.splitRows();
    this.rebuildCart();
    this.ordersChanged.emit();
  }

  /** Records the ordered vaccine as given today and completes its request. */
  recordAdministration(request: MedicationRequest): void {
    if (!this.patient) return;
    const product = request.medicationCodeableConcept?.coding?.[0];
    if (!product?.code) return;
    const immunization: Immunization = {
      resourceType: 'Immunization',
      id: 'imm-' + Date.now().toString(36),
      status: 'completed',
      vaccineCode: { coding: [{ system: SNOMED, code: product.code, display: product.display }], text: product.display },
      patient: { reference: 'Patient/' + this.patient.id },
      occurrenceDateTime: this.today,
      recorded: new Date().toISOString(),
      primarySource: true,
      // R4 Immunization has no basedOn (added in R5): the order is cited in a note.
      note: [{ text: 'Given against vaccine order MedicationRequest/' + request.id }],
    };
    this.patientService.updatePatientMedicationRequest(this.patient.id, request.id, { ...request, status: 'completed' });
    this.immunizationRecorded.emit(immunization);
    this.snackBar.open(
      this.transloco.translate('benefitsDemo.immunizationsRecord.messages.administrationRecorded', { vaccine: product.display }),
      this.transloco.translate('benefitsDemo.clinicalRecord.actions.close'),
      { duration: 3500, horizontalPosition: 'center', verticalPosition: 'top' },
    );
    this.loadOrders();
    this.ordersChanged.emit();
  }

  cancelRequest(request: MedicationRequest): void {
    if (!this.patient) return;
    this.patientService.updatePatientMedicationRequest(this.patient.id, request.id, { ...request, status: 'cancelled' });
    this.loadOrders();
    this.markOrdered();
    this.splitRows();
    this.ordersChanged.emit();
  }

  // -------------------------------------------------------------------------
  // Terminology dialog
  // -------------------------------------------------------------------------

  /** Opens the coded structure behind a dose: its product (given) or the products that fit it (pending). */
  showTerminology(row: DoseRow): void {
    const given = row.administered?.snomedCode;
    const products = given
      ? [this.product(given) ?? { code: given, display: row.administered?.display ?? given, antigens: row.antigens }]
      : this.historyOptions(row);
    this.openTerminology(this.groupName(row.groupId) + ' · ' + this.doseText(row), products, row.antigens);
  }

  /** From a calendar row: the vaccines given in it, then the schedule's orderables, then any product with the group's antigens. */
  showGroupTerminology(groupId: string): void {
    const antigens = this.result?.groups.find((g) => g.vaccineGroup.id === groupId)?.vaccineGroup.antigens
      ?? [...new Set(this.rows.filter((r) => r.groupId === groupId).flatMap((r) => r.antigens))];
    const given = this.rows
      .filter((r) => r.groupId === groupId && r.administered?.snomedCode)
      .map((r) => this.product(r.administered!.snomedCode!))
      .filter((p): p is CatalogProduct => !!p);
    const orderables = (this.catalog?.orderables ?? []).filter((o) => o.vaccineGroup === groupId && o.sources.includes(this.source));
    const same = (this.catalog?.products ?? [])
      .filter((p) => !p.grouper && this.sameAntigens(p, antigens))
      .sort((a, b) => a.display.localeCompare(b.display));
    const products = [...given, ...orderables, ...same].filter((p, i, all) => all.findIndex((x) => x.code === p.code) === i).slice(0, 20);
    this.openTerminology(this.groupName(groupId), products, antigens);
  }

  showLineTerminology(line: CartLine): void {
    const products = line.product ? [line.product, ...line.options.filter((o) => o.code !== line.product!.code)] : line.options;
    const antigens = [...new Set(line.rows.flatMap((r) => r.antigens))];
    this.openTerminology(line.rows.map((r) => this.groupName(r.groupId) + ' · ' + this.doseText(r)).join('; '), products, antigens);
  }

  showRequestTerminology(request: MedicationRequest): void {
    const code = this.requestCode(request);
    const product = this.product(code);
    this.openTerminology('MedicationRequest · ' + this.requestProduct(request), product ? [product] : [], product?.antigens ?? []);
  }

  private openTerminology(heading: string, products: CatalogProduct[], antigens: string[]): void {
    if (!this.catalog) return;
    const data: VaccineTerminologyDialogData = {
      catalog: this.catalog,
      heading,
      products,
      antigens,
      antigenName: (id) => this.antigenName(id),
    };
    this.dialog.open(VaccineTerminologyDialogComponent, { data, width: '900px', maxWidth: '95vw', autoFocus: false });
  }

  // -------------------------------------------------------------------------
  // Labels
  // -------------------------------------------------------------------------

  groupName(groupId: string): string {
    const key = 'benefitsDemo.immunizationsRecord.groups.' + groupId;
    const translated = this.transloco.translate(key);
    return translated === key ? groupId : translated;
  }

  sourceName(source: ScheduleSourceId): string {
    return this.transloco.translate('benefitsDemo.immunizationsRecord.schedules.' + source);
  }

  doseText(row: DoseRow): string {
    if (row.recurring) return this.transloco.translate('benefitsDemo.immunizationsRecord.labels.recurringDose');
    if (row.doseCount <= 1) return this.transloco.translate('benefitsDemo.immunizationsRecord.labels.singleDose');
    return this.transloco.translate('benefitsDemo.immunizationsRecord.labels.dose', { n: row.doseNumber, total: row.doseCount });
  }

  antigenNames(row: DoseRow): string {
    return row.antigens.map((a) => this.antigenName(a)).join(', ');
  }

  antigenName(id: string): string {
    const key = 'benefitsDemo.immunizationsRecord.antigens.' + id;
    const translated = this.transloco.translate(key);
    return translated === key ? this.catalog?.antigens.find((x) => x.id === id)?.name ?? id : translated;
  }

  requestProduct(request: MedicationRequest): string {
    return request.medicationCodeableConcept?.text ?? request.medicationCodeableConcept?.coding?.[0]?.display ?? '';
  }

  requestCode(request: MedicationRequest): string {
    return request.medicationCodeableConcept?.coding?.[0]?.code ?? '';
  }

  dotTooltip(row: DoseRow): string {
    const status = this.transloco.translate('benefitsDemo.immunizationsRecord.status.' + row.status);
    return this.groupName(row.groupId) + ' · ' + this.doseText(row) + ' · ' + (row.date ?? '') + ' · ' + status;
  }

  trackRow(_: number, row: DoseRow): string {
    return row.key;
  }
}
