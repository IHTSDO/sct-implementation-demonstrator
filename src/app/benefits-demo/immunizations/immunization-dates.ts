import { Offset } from './immunization-schedule.model';

/**
 * Calendar-date helpers for the immunization forecast. Dates are ISO strings (YYYY-MM-DD)
 * handled in UTC, so results never shift with the viewer's time zone.
 */

export type IsoDate = string;

function parts(date: IsoDate): [number, number, number] {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return [y, m, d];
}

function fromUtc(ms: number): IsoDate {
  return new Date(ms).toISOString().slice(0, 10);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Adds an offset the way CDSi does: years and months first, then weeks and days. When the
 * resulting day does not exist in the target month (e.g. 31 March + 1 month), the result is
 * the first day of the following month.
 */
export function addOffset(date: IsoDate, offset: Offset | undefined): IsoDate {
  if (!offset) return date;
  let [y, m, d] = parts(date);
  const months = (offset.years ?? 0) * 12 + (offset.months ?? 0);
  if (months) {
    const total = y * 12 + (m - 1) + months;
    y = Math.floor(total / 12);
    m = (total % 12) + 1;
    if (d > daysInMonth(y, m)) {
      d = 1;
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
  }
  const days = (offset.weeks ?? 0) * 7 + (offset.days ?? 0) + Math.floor((offset.hours ?? 0) / 24);
  return fromUtc(Date.UTC(y, m - 1, d) + days * 86_400_000);
}

export function compareDates(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function maxDate(...dates: (IsoDate | undefined)[]): IsoDate | undefined {
  return dates.filter((d): d is IsoDate => !!d).sort().pop();
}

/** True when `date` is on or after the date reached by adding `offset` to `from`. */
export function reached(date: IsoDate, from: IsoDate, offset: Offset | undefined): boolean {
  return compareDates(date, addOffset(from, offset)) >= 0;
}

/** Normalises an ISO date-time or date to YYYY-MM-DD. */
export function toIsoDate(value: string | undefined): IsoDate | undefined {
  if (!value) return undefined;
  const match = value.match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : undefined;
}
